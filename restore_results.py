"""Restore a trusted completed campaign export from stdin into PostgreSQL."""
from collections import Counter
import json
import sys
from uuid import UUID

from psycopg.types.json import Jsonb

from auditbench import connect, init_db


def restore(export):
    campaign, attempts = export['campaign'], export['attempts']
    key = UUID(campaign['id'])
    config = campaign['config']
    expected = {(m, c, r) for m in config['models'] for c in config['cases']
                for r in range(1, config['repeats'] + 1)}
    actual = Counter((r['model'], r['case_id'], r['repetition']) for r in attempts)
    if (campaign['status'] != 'complete' or len(attempts) != config['expected_attempts']
            or set(actual) != expected or any(n != 1 for n in actual.values())
            or any(UUID(r['campaign']) != key for r in attempts)):
        raise ValueError('Expected a complete export with one row per model, case and repetition.')
    init_db()
    with connect() as conn:
        inserted = conn.execute('''INSERT INTO audit_campaigns (id,created_at,status,config)
            VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING id''',
            (key, campaign['created_at'], campaign['status'], Jsonb(config))).fetchone()
        if not inserted:
            existing = conn.execute('SELECT status,config FROM audit_campaigns WHERE id=%s', (key,)).fetchone()
            count = conn.execute('SELECT count(*) FROM audit_attempts WHERE campaign=%s', (key,)).fetchone()['count']
            if existing['status'] == 'complete' and existing['config'] == config and count == len(attempts):
                print(f'Campaign {key} already imported.')
                return
            raise ValueError(f'Campaign {key} exists with different data.')
        with conn.cursor() as cur:
            cur.executemany('''INSERT INTO audit_attempts
                (campaign,model,case_id,repetition,expected_category,status,latency_ms,finding,line_match,error)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)''',
                [(key, r['model'], r['case_id'], r['repetition'], r['expected_category'], r['status'],
                  r['latency_ms'], Jsonb(r['finding']) if r['finding'] is not None else None,
                  r['line_match'], r['error']) for r in attempts])
    print(f'Restored campaign {key} with {len(attempts)} attempts.')


if __name__ == '__main__':
    try:
        restore(json.load(sys.stdin))
    except (ValueError, KeyError, TypeError) as exc:
        raise SystemExit(str(exc)) from None
