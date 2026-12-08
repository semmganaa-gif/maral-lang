# Brief: vocabulary decks for Марал-Од's language app

Марал-Од is a 13-year-old Mongolian girl in 7th grade. Her goal: learn 6 languages. English is intermediate (school level, ~A2–B1); Chinese, Russian, Korean, German, Japanese are beginner (A0). The app shows a few new words per day as flashcards with spaced repetition: the word (large), its reading, the Mongolian meaning, a short example sentence (with reading) and its Mongolian translation. Everything can be read aloud by the phone's voice.

## Output
ONE file: `/home/user/maral-lang/data/<lang>.json`, UTF-8:
{"lang":"<lang>","units":[{"id":"u01","name":"<Mongolian unit name>","words":[ [word, reading, mn, ex, ex_reading, ex_mn], ... ]}, ...]}

- 15 units × 20 words = 300 words. Units go from most useful/easiest to harder; inside a unit, most useful first.
- Unit names in Mongolian (e.g. "Мэндчилгээ", "Тоо", "Гэр бүл", "Сургууль", "Хоол, ундаа", "Өнгө, хэлбэр", "Амьтан", "Цаг, өдөр", "Үйл үг 1", "Тэмдэг нэр", "Хот, газар", "Хобби, спорт", "Бие, эрүүл мэнд", "Хувцас", "Цаг агаар, байгаль"). Adapt to the language (see below).

## Fields (6 strings)
1. word — the item as normally written. Nouns in German WITH article ("der Hund"). Chinese simplified. Japanese as normally written (kanji+kana where usual, kana for words usually written in kana). Korean Hangul. Russian Cyrillic WITHOUT stress marks.
2. reading — Chinese: pinyin with tone marks ("nǐ hǎo"). Japanese: hiragana · romaji ("たべる · taberu"; for kana-only words still give "· romaji"). Korean: Revised Romanization ("annyeonghaseyo"). Russian: the word WITH a stress mark on the stressed vowel using U+0301 ("приве́т"); for one-syllable words just the word. English and German: simple IPA in slashes ("/ˈɛvri/", "/hʊnt/").
3. mn — Mongolian meaning, short (1–4 words), natural.
4. ex — ONE short, natural example sentence using the word, at the learner's level (beginners: 3–7 words, very simple grammar; English: 6–12 words, B1). Teen-friendly topics (school, friends, family, hobbies, food, animals, music, travel).
5. ex_reading — Chinese: pinyin of the whole sentence; Japanese: romaji of the whole sentence; Korean: romanization of the whole sentence; Russian/German/English: "" (empty string).
6. ex_mn — Mongolian translation of the example.

## Language specifics
- en (intermediate): B1–B2 words she probably does NOT know yet but needs: school subjects & academic verbs (analyse, compare, describe…), feelings & personality, technology & internet, environment, travel, health, common phrasal verbs (give up, look after…), useful connectors (however, although, therefore…), common idioms for teens (a piece of cake…). Not basic words like "cat", "red".
- zh, ru, ko, de, ja (beginner): the first 300 most useful words for a teen: greetings & polite phrases (as items), numbers 1–10 + 100, family, school, food, colours, animals, days/time, top verbs, top adjectives, places, hobbies, body, clothes, weather. Short polite expressions count as one item ("谢谢", "Спасибо", "감사합니다", "Danke", "ありがとう").
- ja: prefer the form a beginner meets first (polite です/ます forms in examples). Include basic words she will see in anime/manga only if they are ordinary words.
- ko: examples in polite 해요-style.
- ru: Mongolian speakers read Cyrillic already; stress marks matter most.

## Quality
- Accuracy first: correct meaning, correct readings/tones/stress/IPA, natural examples a native speaker would say. Re-check every reading.
- No duplicates. Age-appropriate.

## Finish
Validate: `python3 /home/user/maral-lang/data/check.py /home/user/maral-lang/data/<lang>.json` and fix every problem. Re-read readings once more.
Report back only: file, unit names, word count, anything unsure (max 8 lines).
