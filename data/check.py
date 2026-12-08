import json,sys,re,unicodedata
bad=0
for f in sys.argv[1:]:
    d=json.load(open(f,encoding='utf-8'));lang=d['lang'];n=0;seen=set()
    assert set(d)=={'lang','units'},'keys'
    for u in d['units']:
        assert set(u)=={'id','name','words'},'unit keys'
        if not re.search('[Ѐ-ӿ]',u['name']):print('ERR unit name not Mongolian',u['name']);bad+=1
        for w in u['words']:
            n+=1;p=f'{f} {u["id"]} {w[0] if w else ""}'
            def e(m):
                global bad;bad+=1;print('ERR',p,'|',m)
            if not(isinstance(w,list) and len(w)==6 and all(isinstance(x,str) for x in w)):e('need 6 strings');continue
            word,rd,mn,ex,exr,exmn=w
            for k,v in (('word',word),('reading',rd),('mn',mn),('ex',ex),('ex_mn',exmn)):
                if not v.strip():e(k+' empty')
            if word in seen:e('duplicate')
            seen.add(word)
            if not re.search('[Ѐ-ӿ]',mn+exmn):e('mn not Cyrillic')
            if lang=='zh':
                if not re.search('[一-鿿]',word+ex):e('no hanzi')
                if not re.search('[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]',rd+exr) and 'ma' not in rd:e('pinyin tones?')
                if not exr.strip():e('ex_reading needed')
            if lang=='ja':
                if '·' not in rd:e('reading must be "かな · romaji"')
                if not exr.strip() or re.search('[぀-ヿ一-鿿]',exr):e('ex_reading must be romaji')
            if lang=='ko':
                if not re.search('[가-힣]',word):e('no hangul')
                if not exr.strip() or re.search('[가-힣]',exr):e('ex_reading must be romanization')
            if lang=='ru':
                syl=len(re.findall('[аеёиоуыэюяАЕЁИОУЫЭЮЯ]',word))
                if syl>1 and '́' not in rd and 'ё' not in rd.lower():e('stress mark missing')
                if unicodedata.normalize('NFC',rd.replace('́',''))!=unicodedata.normalize('NFC',word):e('reading must equal word + stress mark')
                if exr:e('ex_reading must be empty for ru')
            if lang in('en','de'):
                if not(rd.startswith('/') and rd.endswith('/')):e('IPA in slashes')
                if exr:e('ex_reading must be empty')
            if lang=='de' and re.match('^(der|die|das) ',word) is None and word[:1].isupper() and ' ' not in word and word not in('Danke','Hallo','Tschüss','Entschuldigung','Bitte','Ja','Nein'):e('German noun without article?')
    print(f'{f}: {len(d["units"])} units, {n} words')
print('OK' if not bad else f'{bad} problems')
