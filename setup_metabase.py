"""Provision the local Metabase demo and its read-only access to audit metrics."""
import json
from pathlib import Path
import secrets
import subprocess
import time
import urllib.error
import urllib.request


ROOT = Path(__file__).resolve().parent
ORIGIN = 'http://127.0.0.1:8767'
ADMIN_FILE = ROOT / '.metabase-demo.json'
DB_NAME = 'SmartContractTestLab · PostgreSQL'
DASH_NAME = 'SmartContractTestLab · Analyse des campagnes'
READER = 'sctl_report_reader'
READER_PASSWORD = 'local_sctl_report_reader'
SQL_ROLE = '''
DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='sctl_report_reader') THEN
        CREATE ROLE sctl_report_reader LOGIN PASSWORD 'local_sctl_report_reader';
    END IF;
END $$;
GRANT CONNECT ON DATABASE audit TO sctl_report_reader;
GRANT USAGE ON SCHEMA public TO sctl_report_reader;
GRANT SELECT ON TABLE audit_campaigns,audit_attempts TO sctl_report_reader;
'''
LATEST = '''WITH selected AS (
    SELECT id, status FROM audit_campaigns ORDER BY (status='complete') DESC, created_at DESC LIMIT 1
), rows AS (
    SELECT a.* FROM audit_attempts a JOIN selected s ON a.campaign=s.id
)'''
CARDS = [
    ('SCTL · Résultats par modèle', 'table', LATEST + '''
        SELECT model, count(*) AS essais, count(*) FILTER (WHERE status='ok') AS valides,
          count(*) FILTER (WHERE status<>'ok') AS erreurs,
          round(100.0 * count(*) FILTER (WHERE expected_category<>'none' AND finding->>'category'=expected_category)
            / nullif(count(*) FILTER (WHERE expected_category<>'none'),0), 1) AS rappel_famille_pct,
          round((percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)
            FILTER (WHERE status='ok'))::numeric / 1000, 2) AS mediane_secondes
        FROM rows GROUP BY model ORDER BY rappel_famille_pct DESC NULLS LAST''', {}),
    ('SCTL · Catégories correctes par famille', 'bar', LATEST + '''
        SELECT expected_category AS famille, model, count(*) FILTER (WHERE finding->>'category'=expected_category) AS corrects
        FROM rows WHERE expected_category<>'none' GROUP BY expected_category,model ORDER BY famille,model''',
     {'graph.dimensions': ['famille', 'model'], 'graph.metrics': ['corrects']}),
    ('SCTL · Réponses valides et erreurs', 'bar', LATEST + '''
        SELECT model, status, count(*) AS essais FROM rows GROUP BY model,status ORDER BY model,status''',
     {'graph.dimensions': ['model', 'status'], 'graph.metrics': ['essais']}),
]


def request(path, method='GET', body=None, session=None):
    headers = {'Accept': 'application/json'}
    if session:
        headers['X-Metabase-Session'] = session
    data = None
    if body is not None:
        headers['Content-Type'] = 'application/json'
        data = json.dumps(body).encode()
    try:
        req = urllib.request.Request(ORIGIN + path, data=data, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=25) as response:
            content = response.read()
        return json.loads(content) if content else None
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f'Metabase {method} {path}: HTTP {exc.code}') from None


def wait_ready():
    for _ in range(48):
        try:
            if request('/api/health')['status'] == 'ok':
                return
        except (OSError, RuntimeError, ValueError):
            pass
        time.sleep(5)
    raise RuntimeError('Metabase has not finished starting.')


def login():
    if not ADMIN_FILE.exists():
        properties = request('/api/session/properties')
        token = properties.get('setup-token')
        if not token:
            raise RuntimeError(f'Existing Metabase instance: set your local username and password in {ADMIN_FILE.name}.')
        admin = dict(username='audit@smartcontract.test', password=secrets.token_urlsafe(24) + 'aA1!')
        request('/api/setup', 'POST', {
            'token': token,
            'user': {'first_name': 'Audit', 'last_name': 'Solidity', 'email': admin['username'],
                     'password': admin['password'], 'site_name': 'SmartContractTestLab'},
            'prefs': {'site_name': 'SmartContractTestLab', 'site_locale': 'fr', 'allow_tracking': False},
        })
        ADMIN_FILE.write_text(json.dumps(admin, indent=2), encoding='utf-8')
    admin = json.loads(ADMIN_FILE.read_text(encoding='utf-8'))
    return request('/api/session', 'POST', admin)['id']


def provision():
    subprocess.run(['docker', 'compose', 'exec', '-T', 'db', 'psql', '-U', 'audit', '-d', 'audit',
                    '-v', 'ON_ERROR_STOP=1'], cwd=ROOT, input=SQL_ROLE, text=True, check=True)
    wait_ready()
    session = login()
    databases = request('/api/database', session=session)['data']
    database = next((db['id'] for db in databases if db['name'] == DB_NAME), None)
    if database is None:
        database = request('/api/database', 'POST', {
            'name': DB_NAME, 'engine': 'postgres', 'is_full_sync': False,
            'details': {'host': 'db', 'port': 5432, 'dbname': 'audit', 'user': READER,
                        'password': READER_PASSWORD, 'ssl': False},
        }, session)['id']
    dashboards = request('/api/dashboard', session=session)
    dashboard = next((item['id'] for item in dashboards if item['name'] == DASH_NAME), None)
    if dashboard is None:
        dashboard = request('/api/dashboard', 'POST', {'name': DASH_NAME, 'description':
            'Dernière campagne terminée. En cours de première exécution, les graphiques utilisent les mesures disponibles.'}, session)['id']
    existing = request('/api/dashboard/' + str(dashboard), session=session)
    current = {card['card']['name']: card['card_id'] for card in existing['dashcards'] if card.get('card')}
    card_ids = []
    for title, display, sql, settings in CARDS:
        if title in current:
            card_ids.append(current[title])
            continue
        question = request('/api/card', 'POST', {
            'name': title, 'display': display, 'visualization_settings': settings,
            'dataset_query': {'type': 'native', 'native': {'query': sql, 'template-tags': {}}, 'database': database},
        }, session)
        card_ids.append(question['id'])
    if not current or set(card_ids) != set(current.values()):
        locations = [(0, 0, 24, 5), (5, 0, 12, 7), (5, 12, 12, 7)]
        known = {card['card_id']: card['id'] for card in existing['dashcards'] if card.get('card_id')}
        cards = [dict(id=known.get(cid, -i), card_id=cid, row=r, col=c, size_x=w, size_y=h)
                 for i, (cid, (r, c, w, h)) in enumerate(zip(card_ids, locations), 1)]
        request('/api/dashboard/' + str(dashboard), 'PUT', {'dashcards': cards}, session)
    for cid in card_ids:
        result = request(f'/api/card/{cid}/query', 'POST', {}, session)
        if result.get('status') != 'completed':
            raise RuntimeError(f'Chart {cid} did not complete its SQL query.')
    print(f'{ORIGIN}/dashboard/{dashboard}')
    print('Identifiants locaux :', ADMIN_FILE.name)


if __name__ == '__main__':
    provision()
