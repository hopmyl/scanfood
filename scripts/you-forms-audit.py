#!/usr/bin/env python3
"""Аудит: уникальные слова-кандидаты на императив ед.ч. («ты»-форма) в строковых
литералах src/data/*.ts. Печатает слово, число вхождений и пример строки.
Только слова на -й/-ь/-и с длиной > 2, внутри кавычек-строк."""
import re
import sys
from pathlib import Path
from collections import Counter

ROOT = Path('/home/z/my-project/src/data')
# слова в кавычках (однострочные литералы '...' и "...")
STR_RE = re.compile(r"'([^'\n]*)'|\"([^\"\n]*)\"")
WORD_RE = re.compile(r"[А-ЯЁа-яё][а-яё-]*")

counts: Counter[str] = Counter()
examples: dict[str, str] = {}

for f in sorted(ROOT.glob('*.ts')):
    text = f.read_text(encoding='utf-8')
    for m in STR_RE.finditer(text):
        s = m.group(1) or m.group(2) or ''
        # интересуют только «предложные» строки: содержат пробел (не имена/id)
        if ' ' not in s:
            continue
        for w in WORD_RE.findall(s):
            lw = w.lower()
            if len(lw) > 2 and (lw.endswith('й') or lw.endswith('ь') or lw.endswith('и')):
                counts[lw] += 1
                if lw not in examples:
                    examples[lw] = s[:110]

words = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
print(f"unique candidates: {len(words)}")
for w, c in words:
    print(f"{c:4d}  {w}   «{examples[w]}»")
