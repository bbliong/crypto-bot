import json, time, shutil

now_ms = int(time.time() * 1000)
backup_path = f"data/backup-dryrun-before-smartwhale-reset-{now_ms}.json"
shutil.copyfile("data/dryrun-3scenarios-live.json", backup_path)
print(f"Backed up live state to {backup_path}")

with open("data/dryrun-3scenarios-live.json") as f:
    data = json.load(f)

for k in ["ap_smartmoney_convergence_30", "ap_smartmoney_convergence_30_g"]:
    if k in data:
        name = data[k].get("name", k)
        sid = data[k].get("id", k)
        data[k] = {
            "id": sid,
            "name": name,
            "initialCash": 40.0,
            "availableCash": 40.0,
            "totalTrades": 0,
            "winningTrades": 0,
            "losingTrades": 0,
            "realizedPnl": 0.0,
            "totalFeesPaid": 0.0,
            "openPositions": [],
            "closedTrades": [],
            "recentEvents": []
        }
        print(f"Reset {k} to fresh $40.00 capital.")

with open("data/dryrun-3scenarios-live.json", "w") as f:
    json.dump(data, f, indent=2)

print("Done resetting smartwhale scenarios.")
