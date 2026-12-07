"""Fetch the pinned SmartBugs sources and verify their recorded hashes."""
import hashlib
import json
from pathlib import Path
import urllib.parse
import urllib.request


ROOT = Path(__file__).resolve().parent / 'corpus'


def main():
    manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    base = 'https://raw.githubusercontent.com/smartbugs/smartbugs-curated/' + manifest['commit']
    for case in manifest['cases']:
        dest = ROOT / case['local']
        blob = dest.read_bytes().replace(b'\r\n', b'\n') if dest.exists() else None
        matches = blob is not None and hashlib.sha256(blob).hexdigest() == case['sha256']
        if not matches and not case['vulnerable']:
            raise SystemExit('Expected local control missing or modified: ' + case['id'])
        if not matches:
            request = urllib.request.Request(base + '/' + urllib.parse.quote(case['path']),
                                             headers={'User-Agent': 'SmartContractTestLab-Audit/1.0'})
            with urllib.request.urlopen(request, timeout=30) as response:
                blob = response.read().replace(b'\r\n', b'\n')
            if hashlib.sha256(blob).hexdigest() != case['sha256']:
                raise SystemExit('Downloaded file failed checksum: ' + case['id'])
            dest.parent.mkdir(exist_ok=True)
            temp = dest.with_suffix('.download')
            temp.write_bytes(blob)
            temp.replace(dest)
        print(case['id'], 'OK')


if __name__ == '__main__':
    main()
