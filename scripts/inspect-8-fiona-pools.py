import subprocess
import re

cmd = ['journalctl', '--user-unit=crypto-bot-wallet-follower.service', '--since=2026-11-20 04:00:00', '--no-pager']
out = subprocess.check_output(cmd, text=True, errors='ignore')

mints = ["CLYwGKaU", "6UE4K8fV", "2Bir4pJa", "BaRxoMYY", "CNtsRNfx", "BE42Uton", "EmUh5ojQ", "HPaegQHS"]

for idx, m in enumerate(mints, 1):
    print(f"\n{'='*60}")
    print(f"POOL #{idx} - MINT: {m}...")
    print(f"{'='*60}")
    
    # Filter lines mentioning this mint
    lines = [l for l in out.splitlines() if m in l]
    print(f"Total log occurrences: {len(lines)}")
    
    # Key events
    key_lines = [l for l in lines if any(k in l for k in ['TARGET ACTIVITY', 'GRACE WINDOW', 'ENTRY!', 'REJECT', 'SKIP', 'EXIT', 'Trade completed', 'NET_TP', 'STOP_LOSS'])]
    for kl in key_lines[:15]:
        # print concise line
        ts = kl[:15]
        content = kl.split("node[")[1].split("]: ")[1] if "node[" in kl and "]: " in kl else kl
        print(f"  [{ts}] {content[:100]}")
