"""Check data/ui/<code>.json against data/ui/keys.json: every key translated, placeholders kept."""
import json, re, sys
code = sys.argv[1]
keys = json.load(open('data/ui/keys.json', encoding='utf-8'))
tr = json.load(open(f'data/ui/{code}.json', encoding='utf-8'))
bad = 0
for k in keys:
    v = tr.get(k)
    if not isinstance(v, str) or not v.strip():
        print('MISSING', repr(k)); bad += 1; continue
    n = k.count('{}'); ph = re.findall(r'\{\d?\}', v)
    if len(ph) != n or (any(p != '{}' for p in ph) and sorted(ph) != [f'{{{i+1}}}' for i in range(n)]):
        print('PLACEHOLDER', repr(k), '→', repr(v)); bad += 1
    cyr = set(re.findall('[\u0400-\u04FF][\u0400-\u04FF-]*', v)) - set(re.findall('[\u0400-\u04FF][\u0400-\u04FF-]*', k))
    if code != 'ru' and (cyr or re.search('[өүӨҮ]', v)):
        print('CYRILLIC LEFT', repr(k), '→', repr(v)); bad += 1
extra = set(tr) - set(keys)
print(f'{code}: {len(keys)} keys, {bad} problems, {len(extra)} extra')
