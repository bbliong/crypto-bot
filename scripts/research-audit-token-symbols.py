#!/usr/bin/env python3
"""Audit stored Adaptive symbol/name labels against captured current GMGN token_info."""
import argparse
import collections
import csv
import hashlib
import json
import unicodedata
from pathlib import Path
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('data_dir',type=Path)
p.add_argument('metadata_cache',type=Path)
p.add_argument('output_dir',type=Path)
a=p.parse_args()
stored=collections.defaultdict(list)
source_hashes={}
for path in sorted(a.data_dir.rglob('trades.jsonl*')):
    if not path.is_file():continue
    blob=path.read_bytes();source_hashes[str(path)]=hashlib.sha256(blob).hexdigest()
    for line in blob.splitlines():
        if not line.strip():continue
        t=json.loads(line)
        if t.get('laneId')=='lane5':stored[t['mint']].append(t)
def normalized(value):
    return unicodedata.normalize('NFKC',str(value or '')).strip().casefold()
rows=[]
for mint,versions in sorted(stored.items()):
    path=a.metadata_cache/(mint+'.json')
    capture=json.loads(path.read_bytes())
    data=(capture.get('body') or {}).get('data') or {}
    valid=capture.get('status')==200 and (capture.get('body') or {}).get('code')==0 and data.get('address')==mint
    if not valid:raise ValueError('Unverified metadata response: '+mint)
    symbols=sorted({t['symbol'] for t in versions if t.get('symbol') and t['symbol']!='SYNDICATE'})
    names=sorted({t['tokenName'] for t in versions if t.get('tokenName') and t['tokenName']!='Syndicate Token'})
    rows.append({'mint':mint,'storedKnownSymbols':symbols,'storedKnownNames':names,
        'hadPlaceholder':any(t.get('symbol')=='SYNDICATE' for t in versions),
        'hadOnlyPlaceholder':not symbols,'apiSymbol':data.get('symbol'),'apiName':data.get('name'),
        'normalizedSymbol':normalized(data.get('symbol')),'normalizedName':normalized(data.get('name')),
        'knownStoredSymbolMatchesApi':data.get('symbol') in symbols if symbols else None,
        'observedAtMs':capture['observedAtMs'],'responseSha256':hashlib.sha256(path.read_bytes()).hexdigest()})
groups=collections.defaultdict(list)
for r in rows:groups[r['normalizedSymbol']].append(r)
variants=[{'normalizedSymbol':symbol,'mints':len(rs),'names':sorted({r['apiName'] for r in rs}),
    'members':[{'mint':r['mint'],'symbol':r['apiSymbol'],'name':r['apiName']} for r in rs]}
    for symbol,rs in groups.items() if len({r['apiName'] for r in rs})>1]
summary={'uniqueMints':len(rows),'validApiSymbols':sum(bool(r['apiSymbol']) for r in rows),
    'mintsWithKnownStoredSymbol':sum(bool(r['storedKnownSymbols']) for r in rows),
    'knownStoredSymbolMatches':sum(r['knownStoredSymbolMatchesApi'] is True for r in rows),
    'knownStoredSymbolMismatches':sum(r['knownStoredSymbolMatchesApi'] is False for r in rows),
    'placeholderOnlyRecovered':sum(r['hadOnlyPlaceholder'] and bool(r['apiSymbol']) for r in rows),
    'normalizedSymbolGroups':len(groups),'normalizedNameGroups':len({r['normalizedName'] for r in rows}),
    'sameSymbolMultipleNameGroups':len(variants)}
report={'summary':summary,'symbolNameVariants':variants,'rows':rows,
    'limitations':['Current GMGN metadata can recover labels but is not proof metadata was available at historical entry time.',
    'Symbols and names are metadata labels, not unique token identities. Mint is retained as the identity key.',
    'Matching symbols do not by themselves prove common ownership or membership of one token campaign.',
    'No stored trade, live policy, worker, or dashboard was modified. Prior first-name backtests used normalized symbols, with placeholder-only mints kept separate.'],
    'sourceHashes':source_hashes,'scriptSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
a.output_dir.mkdir(parents=True,exist_ok=True)
(a.output_dir/'symbol-name-metadata-audit.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
with (a.output_dir/'symbol-name-metadata-audit.csv').open('w',newline='') as stream:
    w=csv.DictWriter(stream,fieldnames=list(rows[0]),lineterminator='\n');w.writeheader()
    w.writerows({k:'|'.join(v) if isinstance(v,list) else v for k,v in r.items()} for r in rows)
print(json.dumps(summary,indent=2))
