"""Collect the Mongolian UI strings of index.html → data/ui/keys.json.
Template-literal interpolations become {} so runtime text like «5 үг сурсан» matches «{} үг сурсан»."""
import re, json, html, sys
src = open('index.html', encoding='utf-8').read()
CYR = re.compile('[Ѐ-ӿ]')
keys = {}
def add(t, origin):
    t = html.unescape(t).strip()
    if not t or not CYR.search(t): return
    if re.fullmatch(r'[{}\s\W\d]*', t.replace('{}', '')) and not CYR.search(t.replace('{}','')): return
    keys.setdefault(t, origin)
def pieces(text, origin, plain):
    lat = len(re.findall('[A-Za-z]', re.sub(r'<[^>]*>|\$\{[^}]*\}', '', text)))
    cyr = len(CYR.findall(text))
    if lat > 40 and lat > cyr: return            # English AI prompt, not UI
    for m in re.finditer(r'(?:placeholder|aria-label|title)="([^"]*)"', text): add(m.group(1), origin)
    for part in re.split(r'<[^>]*>', text):
        add(part, origin)
        p = html.unescape(part)
        if plain and CYR.search(p):
            if p.startswith(' ') and p.strip(): add('{} ' + p.strip(), origin)
            if p.endswith(' ') and p.strip(): add(p.strip() + ' {}', origin)
# --- static HTML outside <script>/<style>
body = re.sub(r'<script.*?</script>|<style.*?</style>', '', src, flags=re.S)
pieces(body, 'html', False)
# --- JS tokenizer
js = re.search(r'<script type="module">(.*)</script>', src, re.S).group(1)
def scan(s, i, end_char=None):
    """scan code from i; returns index after end_char (for ${...} bodies)."""
    depth = 0; prev = '('
    n = len(s)
    while i < n:
        c = s[i]
        if c in ' \t\r\n': i += 1; continue
        if s.startswith('//', i): i = s.find('\n', i); i = n if i < 0 else i; continue
        if s.startswith('/*', i): i = s.find('*/', i) + 2; continue
        if c in '\'"':
            j = i + 1; buf = []
            while s[j] != c:
                if s[j] == '\\': buf.append(s[j+1]); j += 2; continue
                buf.append(s[j]); j += 1
            pieces(''.join(buf), 'js', True); i = j + 1; prev = 'a'; continue
        if c == '`':
            i, text = template(s, i + 1); pieces(text, 'js', False); prev = 'a'; continue
        if c == '/' and prev in '(,=:[!&|?{};+-*%<>~^':
            j = i + 1; cls = False
            while True:
                if s[j] == '\\': j += 2; continue
                if s[j] == '[': cls = True
                elif s[j] == ']': cls = False
                elif s[j] == '/' and not cls: break
                j += 1
            i = j + 1
            while i < n and s[i].isalpha(): i += 1
            prev = 'a'; continue
        if c == '{': depth += 1
        if c == '}':
            if depth == 0 and end_char == '}': return i + 1
            depth -= 1
        prev = c if not (c.isalnum() or c in '_$') else 'a'
        if c == ')' or c == ']': prev = 'a'
        i += 1
    return i
def template(s, i):
    out = []
    while s[i] != '`':
        if s[i] == '\\': out.append(s[i+1]); i += 2; continue
        if s.startswith('${', i):
            i = scan(s, i + 2, '}'); out.append('{}'); continue
        out.append(s[i]); i += 1
    return i + 1, ''.join(out)
scan(js, 0)
out = sorted(keys)
json.dump(out, open('data/ui/keys.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
print(len(out), 'keys')
