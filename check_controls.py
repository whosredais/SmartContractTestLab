"""Compile the original negative controls offline. No model-supplied source is run."""
import argparse
import json
from pathlib import Path
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', default='sctl-foundry:local')
    args = parser.parse_args()
    controls = Path(__file__).resolve().parent / 'corpus' / 'controls'
    command = ['docker', 'run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
               '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '128',
               '--memory', '512m', '--tmpfs', '/tmp:rw,nosuid,size=64m', '-e', 'HOME=/tmp',
               '--mount', f'type=bind,source={controls},target=/controls,readonly',
               '--workdir', '/tmp', '--entrypoint', 'sh', args.image, '-ec',
               'forge --version; /usr/local/bin/solc --version; '
               'forge build --contracts /controls --out /tmp/out --cache-path /tmp/cache '
               '--use /usr/local/bin/solc --offline --skip test --skip script']
    proc = subprocess.run(command, capture_output=True, encoding='utf-8', errors='replace', timeout=90)
    print(proc.stdout, end='')
    print(proc.stderr, end='')
    return proc.returncode


if __name__ == '__main__':
    raise SystemExit(main())
