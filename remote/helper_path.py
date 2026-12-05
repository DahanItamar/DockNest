import os, pathlib, sys

here = pathlib.Path(__file__).resolve().parent
choices = [os.environ.get('DOCKNEST_HELPER_DIR'), here.parent / 'build' / 'remote', here / 'bundle']
folder = next((pathlib.Path(c) for c in choices if c and (pathlib.Path(c) / 'helper.py').is_file()), None)
if folder is None:
    raise SystemExit('Built helper not found. Run `npm run build:helper` first (writes build/remote/helper.py).')
sources = list((here / 'helper').glob('*.py')) if folder == here.parent / 'build' / 'remote' else []
if sources and max(p.stat().st_mtime for p in sources) > (folder / 'helper.py').stat().st_mtime:
    raise SystemExit('The built helper is older than remote/helper/. Run `npm run build:helper` again.')
sys.path.insert(0, str(folder))
