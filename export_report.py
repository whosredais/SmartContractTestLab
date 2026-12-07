"""Export an immutable campaign to portable JSON and a printable French report."""
import argparse
from html import escape
import json
from pathlib import Path
from statistics import mean
from uuid import UUID
from urllib.request import urlopen


def cells(rows):
    return ''.join('<tr>' + ''.join(f'<td>{escape(str(value))}</td>' for value in row) + '</tr>' for row in rows)


def table(headers, rows):
    return '<table><thead><tr>' + ''.join(f'<th scope="col">{escape(h)}</th>' for h in headers) + '</tr></thead><tbody>' + cells(rows) + '</tbody></table>'


def percentage(value):
    return '—' if value is None else f'{100 * value:.1f} %'.replace('.', ',')


def make_report(data):
    campaign = data['campaign']
    config = campaign['config']
    metrics = data['metrics']
    attempts = data['attempts']
    complete = campaign['status'] == 'complete' and len(attempts) == config['expected_attempts']
    scores = table(['Modèle', 'Valides', 'VP / FP / FN / VN', 'Précision', 'F1', 'Rappel global', 'Catégorie', 'Ligne', 'Moyenne (ms)', 'Médiane (ms)'],
                   [[m['model'], f"{m['valid']}/{m['attempts']}", f"{m['tp']} / {m['fp']} / {m['fn']} / {m['tn']}",
                     percentage(m['precision']), percentage(m['f1_valid']), percentage(m['recall_all']),
                     percentage(m['category_recall']), percentage(m['line_recall']),
                     round(m['mean_latency_ms']) if m['mean_latency_ms'] is not None else '—',
                     round(m['median_latency_ms']) if m['median_latency_ms'] is not None else '—'] for m in metrics])
    families = table(['Modèle', 'Famille', 'Catégorie correcte / cas positifs'],
                     [[m['model'], c['category'], f"{c['correct']}/{c['total']}"] for m in metrics for c in m['categories']])
    errors = table(['Modèle', 'État', 'Nombre'], [[m['model'], status, count]
                   for m in metrics for status, count in m['errors'].items()] or [['Tous', 'Aucune erreur enregistrée', 0]])
    recommendations = []
    for model in config['models']:
        example = next((r for r in attempts if r['model'] == model and r['status'] == 'ok'
                        and r['expected_category'] != 'none' and r['line_match'] is True
                        and r['finding']['category'] == r['expected_category']), None)
        if example:
            recommendations.append([model, example['case_id'], example['finding']['recommendation']])
    advice = table(['Modèle', 'Cas', 'Conseil brut à relire'], recommendations) if recommendations else '<p>Aucun exemple remplissant les critères de sélection.</p>'
    manual_review = ''
    if any(r['case_id'] == 'SB-06' and r['model'] == 'qwen2.5-coder:1.5b' and r.get('finding')
           and 'safe addition operator' in r['finding']['recommendation'] for r in attempts):
        manual_review = ('<p>Sur SB-06, Qwen reconnaît la famille arithmétique, mais présente à tort '
                         '<code>+=</code> comme une addition sûre. Le contrat cible Solidity 0.4.25. '
                         'Les contrôles par défaut datent de <a href="https://docs.soliditylang.org/en/v0.8.13/080-breaking-changes.html">Solidity 0.8.0</a>. '
                         'La catégorie prédite ne suffit pas pour évaluer le conseil.</p>')
        if any(r['case_id'] == 'SB-06' and r['model'] == 'smollm2:1.7b'
               and r.get('finding') and 'BigUint.js' in r['finding']['recommendation'] for r in attempts):
            manual_review += ('<p>Sur le même cas, SmolLM2 trouve aussi la bonne famille puis recommande '
                              'une bibliothèque JavaScript pour le contrat Solidity.</p>')
        if any(r['case_id'] == 'SB-06' and r['model'] == 'granite3.3:2b' and r.get('finding')
               and r['line_match'] is False and 'SafeMath' in r['finding']['recommendation'] for r in attempts):
            manual_review += ('<p>Granite propose un contrôle de dépassement pertinent sur ce cas. '
                              'La ligne qu’il indique diffère de l’annotation.</p>')
    eligible = [(m['category_recall'], m) for m in metrics if m['valid'] and m['category_recall'] is not None]
    interpretation = 'La campagne est partielle. Les résultats décrivent les essais déjà enregistrés.'
    if complete and eligible:
        best = max(score for score, _ in eligible)
        leaders = ', '.join(m['model'] for score, m in eligible if score == best)
        interpretation = f'Meilleur rappel de catégorie observé sur ce corpus ({percentage(best)}) : {leaders}.'
    wrong_controls = [m for m in metrics if m['attempts'] == len(config['cases'])*config['repeats']
                      and m['tn'] == 0 and m['fp'] > 0]
    control_note = ''
    if wrong_controls:
        labels = ', '.join(f"{m['model']} ({m['fp']}/{m['fp']+m['tn']})" for m in wrong_controls)
        control_note = '<p>' + escape(f'Tous les témoins négatifs avec une réponse valide ont été signalés à tort par {labels}.') + '</p>'
    return f'''<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>SmartContractTestLab — rapport expérimental</title><style>
body{{font:16px/1.55 system-ui,sans-serif;color:#17312d;max-width:1100px;margin:45px auto;padding:0 22px}}h1{{font-size:2.6rem;line-height:1.12}}h2{{margin-top:30px;font-size:1.35rem}}table{{border-collapse:collapse;width:100%;font-size:.91rem}}td,th{{border:1px solid #b9ccc5;padding:8px;text-align:left;vertical-align:top}}thead{{background:#e4f2ed}}.scroll{{overflow:auto}}code{{overflow-wrap:anywhere}}@media print{{body{{margin:10mm auto;padding:0;font-size:11pt}}thead{{display:table-header-group}}tr{{break-inside:avoid}}h2{{break-after:avoid}}}}
</style></head><body><h1>Évaluation de modèles de langage pour l’audit de contrats Solidity</h1>
<p>SmartContractTestLab · Rapport expérimental · Campagne <code>{escape(campaign['id'])}</code></p>
<p>{escape(interpretation)} La campagne contient {len(attempts)} essais enregistrés sur {config['expected_attempts']} prévus. État de la campagne : {escape(campaign['status'])}.</p>
<h2>Objectif et périmètre</h2><p>Comparer la capacité des modèles à détecter un défaut, à identifier sa famille, à localiser une ligne annotée et à proposer une mesure de correction en prose. Le volet de génération et d’exécution automatique d’exploits demandé dans le cahier des charges reste hors périmètre. La qualité des conseils fait l’objet d’une inspection qualitative.</p>
<h2>Corpus et protocole</h2><p>Le corpus complet rassemble 15 cas SmartBugs répartis dans cinq familles et cinq témoins synthétiques. Les cas annotés sont monofamille, courts et sans import apparent. Les commentaires sont neutralisés et les numéros de ligne conservés. Chaque modèle reçoit les mêmes cas et le même prompt. Le backend valide le JSON avant d’enregistrer le résultat dans PostgreSQL. FastAPI et Metabase utilisent cette base pour afficher les résultats.</p>
<p>Fournisseur : {escape(config['provider'])}. Nombre de cas : {len(config['cases'])}. Répétitions : {config['repeats']}. Protocole : <code>{escape(config['protocol'])}</code>. Commit du corpus : <code>{escape(config['dataset_commit'])}</code>. Empreinte du prompt : <code>{escape(config['prompt_sha256'])}</code>.</p>
<h2>Résultats quantitatifs</h2><div class="scroll">{scores}</div>{control_note}
<p>VP, FP, FN et VN désignent vrais positifs, faux positifs, faux négatifs et vrais négatifs. Le F1 et la précision utilisent les réponses valides. Le rappel global rapporte les vrais positifs à tous les cas positifs essayés. Le rappel de catégorie exige la bonne famille. Le rappel de ligne exige aussi une intersection avec les lignes annotées. Les durées moyenne et médiane portent sur les réponses valides et incluent le temps d’appel et de traitement.</p>
<h2>Résultats par famille</h2><div class="scroll">{families}</div>
<h2>Erreurs</h2>{errors}
<h2>Exemples de conseils produits</h2><p>Premier exemple par modèle ayant obtenu la bonne famille et au moins une ligne annotée. Le conseil est reproduit à titre qualitatif.</p>{advice}{manual_review}
<h2>Limites</h2><p>Le corpus est petit. Les témoins synthétiques sont plus courts que la plupart des cas annotés. Les corpus publics peuvent figurer dans les données d’entraînement. Une autre localisation peut être pertinente même si elle ne correspond pas à l’annotation. La durée dépend du matériel, du fournisseur et du trafic. Ces données permettent une comparaison exploratoire sur ce corpus et ce protocole.</p>
<h2>Sources</h2><ul><li><a href="https://github.com/smartbugs/smartbugs-curated">SmartBugs Curated, corpus et annotations</a></li>
<li><a href="https://arxiv.org/abs/2007.04771">Ferreira et al., SmartBugs: A Framework to Analyze Solidity Smart Contracts</a></li></ul></body></html>'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('campaign', type=UUID)
    parser.add_argument('--output', type=Path, default=Path('deliverables'))
    args = parser.parse_args()
    with urlopen(f'http://127.0.0.1:8765/api/campaigns/{args.campaign}', timeout=30) as response:
        data = json.load(response)
    for metric in data['metrics']:
        if 'mean_latency_ms' not in metric:
            times = [r['latency_ms'] for r in data['attempts'] if r['model'] == metric['model'] and r['status'] == 'ok']
            metric['mean_latency_ms'] = mean(times) if times else None
    args.output.mkdir(exist_ok=True, parents=True)
    (args.output / 'resultats.json').write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    (args.output / 'rapport.html').write_text(make_report(data), encoding='utf-8')
    print(args.output.resolve())


if __name__ == '__main__':
    main()
