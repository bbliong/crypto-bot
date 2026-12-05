import json, subprocess

cmd = "journalctl --user-unit=crypto-bot-wallet-follower.service --since=\"2026-11-09 07:31:00\" --until=\"2026-11-09 07:45:00\" --no-pager"
p = subprocess.Popen(cmd, shell=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

lines = []
for l in p.stdout:
    lines.append(l.strip())

mints = {
    "3J5CAHt7": "Gen 1 (3J5CAHt7...)",
    "D43Sn8ye": "Gen 2 (D43Sn8ye...)",
    "GVjwMM3d": "Gen 3 (GVjwMM3d...)",
    "PEY1xp5F": "Gen 4 (PEY1xp5F...)"
}

print(f"Total baris log: {len(lines)}")

for prefix, label in mints.items():
    print(f"\n{'='*30} {label} {'='*30}")
    m_lines = [l for l in lines if prefix in l]
    print(f"Total aktivitas terdeteksi: {len(m_lines)}")
    
    # Ambil pool creation & target buy
    for l in m_lines:
        if "DEV-RADAR TRIGGER" in l or "FIRST_BUY" in l or "Lapis" in l or "Tipe Pool" in l or "DEAD_POOL" in l or "STOP_LOSS" in l or "EMERGENCY" in l or "TIMEOUT" in l or "Siklus #" in l:
            # potong waktu dan pesan
            parts = l.split("node[2943925]: ")
            if len(parts) == 2:
                time_wib = parts[0].split()[-1]
                msg = parts[1][:120]
                print(f"[{time_wib}] {msg}")
