"""API for defensive audit campaigns and user-submitted contracts."""
from collections import Counter
from contextlib import asynccontextmanager
from statistics import mean, median
from types import SimpleNamespace
from typing import Literal
from uuid import UUID

from fastapi import BackgroundTasks, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from auditbench import ROOT, connect, execute_campaign, init_db, prepare_campaign, read_manifest
from personal_audit import OllamaModel, init_personal_audits, router as personal_router


class LocalCampaign(BaseModel):
    models: list[OllamaModel] = Field(min_length=1, max_length=3)
    limit: Literal[0, 2] = 0


@asynccontextmanager
async def lifespan(app):
    init_db()
    init_personal_audits()
    yield


app = FastAPI(title='SmartContractTestLab', lifespan=lifespan)
app.include_router(personal_router)
app.mount('/assets', StaticFiles(directory=ROOT / 'assets'), name='assets')


def ratio(numerator, denominator):
    return numerator / denominator if denominator else None


def model_metrics(rows, models):
    summary = []
    for model in models:
        selected = [r for r in rows if r['model'] == model]
        valid = [r for r in selected if r['status'] == 'ok']
        counts = Counter((r['expected_category'] != 'none', r['finding']['vulnerable']) for r in valid)
        tp, fp, fn, tn = (counts[key] for key in [(True, True), (False, True), (True, False), (False, False)])
        positives = [r for r in selected if r['expected_category'] != 'none']
        latencies = [r['latency_ms'] for r in valid]
        exact_category = sum(r['finding']['category'] == r['expected_category'] for r in valid
                             if r['expected_category'] != 'none')
        localized = sum(r['line_match'] is True for r in valid if r['expected_category'] != 'none')
        categories = []
        for category in sorted({r['expected_category'] for r in positives}):
            cohort = [r for r in positives if r['expected_category'] == category]
            categories.append(dict(category=category, total=len(cohort), correct=sum(
                r['status'] == 'ok' and r['finding']['category'] == category for r in cohort)))
        summary.append(dict(model=model, attempts=len(selected), valid=len(valid),
                            errors=dict(Counter(r['status'] for r in selected if r['status'] != 'ok')),
                            tp=tp, fp=fp, fn=fn, tn=tn,
                            precision=ratio(tp, tp+fp), recall_valid=ratio(tp, tp+fn),
                            recall_all=ratio(tp, len(positives)), f1_valid=ratio(2*tp, 2*tp+fp+fn),
                            category_recall=ratio(exact_category, len(positives)),
                            line_recall=ratio(localized, len(positives)),
                            median_latency_ms=median(latencies) if latencies else None,
                            mean_latency_ms=mean(latencies) if latencies else None,
                            categories=categories))
    return summary


@app.get('/', include_in_schema=False)
def dashboard():
    return FileResponse(ROOT / 'dashboard.html', headers={'Cache-Control': 'no-cache'})


@app.get('/api/health')
def health():
    with connect() as conn:
        conn.execute('SELECT 1')
    return {'status': 'ok', 'database': 'PostgreSQL'}


@app.get('/api/corpus')
def corpus():
    return read_manifest()


@app.get('/api/campaigns')
def campaigns():
    with connect() as conn:
        return conn.execute('SELECT * FROM audit_campaigns ORDER BY created_at DESC').fetchall()


@app.post('/api/campaigns', status_code=202)
def start_campaign(request: LocalCampaign, background: BackgroundTasks):
    if len(request.models) != len(set(request.models)):
        raise HTTPException(status_code=422, detail='Select distinct models.')
    args = SimpleNamespace(provider='ollama', models=request.models, concurrency=1,
                           repeats=1, limit=request.limit)
    try:
        campaign_id, cases = prepare_campaign(args, reject_running_local=True)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    background.add_task(execute_campaign, args, campaign_id, cases)
    return {'id': campaign_id, 'status': 'running'}


@app.get('/api/campaigns/{campaign_id}')
def campaign(campaign_id: UUID):
    with connect() as conn:
        campaign = conn.execute('SELECT * FROM audit_campaigns WHERE id=%s', (campaign_id,)).fetchone()
        if not campaign:
            raise HTTPException(status_code=404, detail='Campaign not found')
        rows = conn.execute('SELECT * FROM audit_attempts WHERE campaign=%s ORDER BY model, repetition, case_id',
                            (campaign_id,)).fetchall()
    return {'campaign': campaign, 'metrics': model_metrics(rows, campaign['config']['models']), 'attempts': rows}
