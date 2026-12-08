"""Add word-unit names (data/ui/units.py) to every data/ui/<lang>.json."""
import json, runpy
U = runpy.run_path('data/ui/units.py')['U']
for i, code in enumerate(['en', 'zh', 'ru', 'ko', 'de', 'ja']):
    p = f'data/ui/{code}.json'
    try: d = json.load(open(p, encoding='utf-8'))
    except FileNotFoundError: print('skip', code); continue
    for k, v in U.items(): d.setdefault(k, v[i])
    json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
    print(code, len(d))
