#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <limits>
#include <unordered_set>
#include <vector>

struct Event { double trigger, pnl, seconds; int code; };
struct History {
    double entry, exit, actual, fee, rugFee, ready;
    bool comparable, train;
    std::vector<Event> events;
};
struct Config { int tp = 0, sl = 0, trail = 0, hold = 0, offset = 0; };
struct Metrics {
    int count = 0, wins = 0, rugs = 0, unsupported = 0;
    double net = 0, gross = 0, peak = 0, drawdown = 0;
    void add(const History& history, const Event& event) {
        if (event.code == 5) { unsupported++; return; }
        const double gain = event.pnl * 0.005;
        const double value = gain - (event.pnl <= -99 ? history.rugFee : history.fee);
        count++; wins += value > 0; rugs += event.pnl <= -99;
        gross += gain; net += value;
        peak = std::max(peak, net); drawdown = std::max(drawdown, peak - net);
    }
};
struct Result {
    Config config;
    std::array<Metrics, 3> metrics;
    uint64_t signature = 0;
};
struct Review {
    int at;
    std::vector<int> fit;
    Config choice;
    double score = -1e100;
};

std::vector<double> tps, stops, holds, offsets;
std::vector<std::array<double, 2>> trails;
std::vector<History> histories;
int tpCount, slCount, trailCount, holdCount, offsetCount;

Event choose(const History& history, const Config& c, bool postRug) {
    const int deadlineIndex = tpCount + slCount + trailCount + (c.hold * offsetCount + c.offset) * 2 + postRug;
    Event selected = history.events[deadlineIndex];
    // Deadline wins ties, then TP, trailing and SL in the production evaluation order.
    for (int index : {c.tp, tpCount + slCount + c.trail, tpCount + c.sl}) {
        if (history.events[index].trigger < selected.trigger) selected = history.events[index];
    }
    const Event& terminal = history.events[tpCount + slCount + trailCount + holdCount * offsetCount * 2];
    if (terminal.trigger < selected.trigger) selected = terminal;
    return selected;
}

bool consumeRugs(std::vector<double>& pending, double time) {
    bool post = false;
    for (size_t i = 0; i < pending.size();) {
        if (pending[i] <= time) { post = true; pending[i] = pending.back(); pending.pop_back(); }
        else i++;
    }
    return post;
}

void scheduleRug(std::vector<double>& pending, const History& h, const Event& result) {
    if (result.code == 5) {
        if (h.actual <= -99) pending.push_back(h.exit);
    } else if (result.pnl <= -99) pending.push_back(h.entry + result.seconds);
}

bool safer(const Config& a, const Config& b) {
    if (holds[a.hold] != holds[b.hold]) return holds[a.hold] < holds[b.hold];
    if (stops[a.sl] != stops[b.sl]) return stops[a.sl] > stops[b.sl];
    if (tps[a.tp] != tps[b.tp]) return tps[a.tp] < tps[b.tp];
    if (a.trail != b.trail) return a.trail < b.trail;
    return a.offset < b.offset;
}

bool better(const Result& a, const Result& b) {
    const auto& x = a.metrics[1]; const auto& y = b.metrics[1];
    if (std::abs(x.net - y.net) > 1e-8) return x.net > y.net;
    if (x.rugs != y.rugs) return x.rugs < y.rugs;
    if (std::abs(x.drawdown - y.drawdown) > 1e-8) return x.drawdown < y.drawdown;
    return safer(a.config, b.config);
}

void writeConfig(std::ostream& out, const Config& c) {
    out << "{\"tp\":" << tps[c.tp] << ",\"sl\":" << stops[c.sl]
        << ",\"tr\":" << trails[c.trail][0] << ",\"dist\":" << trails[c.trail][1]
        << ",\"h\":" << holds[c.hold] << ",\"cap\":" << holds[c.hold] + offsets[c.offset] << "}";
}

void writeMetrics(std::ostream& out, const std::array<Metrics, 3>& metrics) {
    out << "{";
    const char* names[] = {"all", "train", "test"};
    for (int i = 0; i < 3; i++) {
        if (i) out << ",";
        const auto& m = metrics[i];
        out << "\"" << names[i] << "\":{\"count\":" << m.count << ",\"unsupported\":" << m.unsupported
            << ",\"netUsd\":" << m.net << ",\"grossUsd\":" << m.gross << ",\"wins\":" << m.wins
            << ",\"rugs\":" << m.rugs << ",\"maxDrawdownUsd\":" << m.drawdown << "}";
    }
    out << "}";
}

int main(int argc, char** argv) {
    if (argc != 3) { std::cerr << "Usage: search-adaptive-grid input output.json\n"; return 1; }
    std::ifstream input(argv[1]);
    int count; input >> count >> tpCount >> slCount >> trailCount >> holdCount >> offsetCount;
    tps.resize(tpCount); stops.resize(slCount); trails.resize(trailCount);
    holds.resize(holdCount); offsets.resize(offsetCount);
    for (auto& v : tps) input >> v;
    for (auto& v : stops) input >> v;
    for (auto& v : trails) input >> v[0] >> v[1];
    for (auto& v : holds) input >> v;
    for (auto& v : offsets) input >> v;
    histories.resize(count);
    const int eventCount = tpCount + slCount + trailCount + holdCount * offsetCount * 2 + 3;
    for (auto& h : histories) {
        input >> h.entry >> h.exit >> h.actual >> h.fee >> h.rugFee >> h.comparable >> h.train >> h.ready;
        h.events.resize(eventCount);
        for (auto& e : h.events) input >> e.trigger >> e.pnl >> e.seconds >> e.code;
    }
    int reviewCount; input >> reviewCount;
    std::vector<Review> reviews(reviewCount);
    for (auto& r : reviews) {
        int size; input >> r.at >> size; r.fit.resize(size);
        for (auto& i : r.fit) input >> i;
    }
    if (!input) { std::cerr << "Invalid search input\n"; return 1; }
    std::vector<Event> outcomes(count);
    std::vector<Result> top;
    std::unordered_set<uint64_t> signatures;
    std::vector<double> pending; pending.reserve(count);
    long long evaluated = 0, valid = 0;
    for (int tp = 0; tp < tpCount; tp++) for (int sl = 0; sl < slCount; sl++)
    for (int trail = 0; trail < trailCount; trail++) {
        if (trails[trail][0] >= tps[tp]) continue;
        for (int hold = 0; hold < holdCount; hold++) for (int offset = 0; offset < offsetCount; offset++) {
            Config c{tp, sl, trail, hold, offset};
            Result result; result.config = c; result.signature = 1469598103934665603ULL;
            pending.clear();
            for (int i = 0; i < count; i++) {
                const auto& h = histories[i];
                Event event = choose(h, c, consumeRugs(pending, h.entry));
                outcomes[i] = event;
                scheduleRug(pending, h, event);
                if (!h.comparable) continue;
                result.metrics[0].add(h, event);
                result.metrics[h.train ? 1 : 2].add(h, event);
                if (h.train) {
                    result.signature ^= static_cast<uint64_t>(std::llround(event.pnl * 10000));
                    result.signature *= 1099511628211ULL;
                    result.signature ^= static_cast<uint64_t>(std::llround(event.seconds * 1000));
                    result.signature *= 1099511628211ULL;
                }
            }
            evaluated++;
            if (evaluated % 250000 == 0) std::cerr << "evaluated " << evaluated << " configurations\n";
            // Training selection never reads holdout performance or coverage.
            if (result.metrics[1].unsupported == 0) {
                valid++; signatures.insert(result.signature);
                auto duplicate = std::find_if(top.begin(), top.end(), [&](const Result& x) { return x.signature == result.signature; });
                if (duplicate != top.end()) { if (better(result, *duplicate)) *duplicate = result; }
                else if (top.size() < 5 || better(result, top.back())) top.push_back(result);
                std::sort(top.begin(), top.end(), better);
                if (top.size() > 5) top.resize(5);
            }
            for (auto& r : reviews) {
                double score = 0; bool supported = true;
                for (int i : r.fit) {
                    if (outcomes[i].code == 5) { supported = false; break; }
                    score += outcomes[i].pnl * 0.005 - (outcomes[i].pnl <= -99 ? histories[i].rugFee : histories[i].fee);
                }
                if (supported && (score > r.score + 1e-8 || (std::abs(score - r.score) <= 1e-8 && safer(c, r.choice)))) {
                    r.score = score; r.choice = c;
                }
            }
        }
    }
    std::array<Metrics, 3> walk, baseline, recorded;
    pending.clear();
    int review = -1;
    for (int i = 0; i < count; i++) {
        const auto& h = histories[i];
        while (review + 1 < reviewCount && reviews[review + 1].at <= i) review++;
        bool post = consumeRugs(pending, h.entry);
        Event event = review >= 0 ? choose(h, reviews[review].choice, post)
            : Event{0, h.actual, h.exit - h.entry, h.actual <= -99 ? 4 : 3};
        scheduleRug(pending, h, event);
        if (h.comparable) { walk[0].add(h, event); walk[h.train ? 1 : 2].add(h, event); }
    }
    pending.clear();
    for (const auto& h : histories) {
        const Event& event = h.events[eventCount - 2 + consumeRugs(pending, h.entry)];
        scheduleRug(pending, h, event);
        if (!h.comparable) continue;
        baseline[0].add(h, event); baseline[h.train ? 1 : 2].add(h, event);
        Event actual{0, h.actual, h.exit - h.entry, h.actual <= -99 ? 4 : 3};
        recorded[0].add(h, actual); recorded[h.train ? 1 : 2].add(h, actual);
    }
    std::ofstream out(argv[2]); out.precision(12);
    out << "{\"evaluated\":" << evaluated << ",\"validTraining\":" << valid
        << ",\"uniqueTrainingPaths\":" << signatures.size() << ",\"baseline\":";
    writeMetrics(out, baseline); out << ",\"recorded\":"; writeMetrics(out, recorded);
    out << ",\"walkForward\":"; writeMetrics(out, walk);
    out << ",\"topTraining\":[";
    for (size_t i = 0; i < top.size(); i++) {
        if (i) out << ",";
        out << "{\"params\":"; writeConfig(out, top[i].config);
        out << ",\"metrics\":"; writeMetrics(out, top[i].metrics); out << "}";
    }
    out << "],\"reviews\":[";
    for (size_t i = 0; i < reviews.size(); i++) {
        if (i) out << ",";
        out << "{\"at\":" << reviews[i].at << ",\"fitNetUsd\":" << reviews[i].score << ",\"params\":";
        writeConfig(out, reviews[i].choice); out << "}";
    }
    out << "]}\n";
    std::cerr << "finished " << evaluated << ", unique training paths " << signatures.size() << "\n";
}
