import importlib.util
import json
import pathlib
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('dip_flow', pathlib.Path(__file__).with_name('research-first-dip-flow.py'))
flow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(flow)


class HistoricalFlowTests(unittest.TestCase):
    def test_missing_bundler_snapshot_is_unknown_and_an_explicit_zero_is_valid(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            file = root / 'bundler-stat-MINT.json'
            file.write_text(json.dumps({'status': 200, 'body': {'code': 0, 'data': None}}))
            self.assertIsNone(flow.bundler_snapshot(root, 'MINT'))
            file.write_text(json.dumps({'status': 200, 'fetchedAtMs': 2000, 'body': {'code': 0, 'data': {'bundler_count': 0}}}))
            self.assertEqual(flow.bundler_snapshot(root, 'MINT')['bundlerCount'], 0)

    def test_gate_after_a_bounce_is_never_backdated_into_that_decision(self):
        rows = [{'timeMs': 1000, 'knownBundlers': 0}, {'timeMs': 3000, 'knownBundlers': 5}]
        self.assertEqual(flow.last_before(rows, 2000)['knownBundlers'], 0)
        self.assertIsNone(flow.last_before(rows, 500))

    def test_anonymous_concurrent_gate_metrics_are_excluded(self):
        tokens = {m: {'poolCreatedAtMs': 1000} for m in ['AAAAAAAA111', 'BBBBBBBB222']}
        lines = ['1 x [WS TICK GATE] untuk AAAAAAAA...', '2 x [WS TICK GATE] untuk BBBBBBBB...',
                 '3 x [WS GATE] uniqB=18 | synBund=2 | addBuy=50.0 SOL | net=+40.0 SOL']
        result, ambiguous = flow.parse_gates(lines, tokens)
        self.assertEqual(dict(result), {})
        self.assertEqual(ambiguous, 1)

    def test_explicit_entry_mint_resolves_concurrent_confirmation(self):
        tokens = {m: {'poolCreatedAtMs': 1000} for m in ['AAAAAAAA111', 'BBBBBBBB222']}
        lines = ['1 x [WS TICK GATE] untuk AAAAAAAA...', '2 x [WS TICK GATE] untuk BBBBBBBB...',
                 '3 x [WS BUNDLER CONFIRMED] uniqB=18 | synBund=2 | addBuy=50.0 SOL | net=+40.0 SOL',
                 '3.01 x Token: Test | Mint: BBBBBBBB222 | Modal: $0.50']
        result, ambiguous = flow.parse_gates(lines, tokens)
        self.assertEqual(ambiguous, 0)
        self.assertEqual(result['BBBBBBBB222'][0]['knownBundlers'], 2)
        self.assertNotIn('AAAAAAAA111', result)

    def test_partial_wallet_pagination_cannot_be_interpreted_as_no_buys(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / 'WHALE-buy-coverage.json').write_text(json.dumps({'complete': False}))
            with self.assertRaisesRegex(AssertionError, 'Incomplete WHALE'):
                flow.read_buys(root, {})

    def test_duplicate_wallet_pages_do_not_inflate_sol_and_other_quote_assets_are_excluded(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            for role, wallet in flow.WALLETS.items():
                (root / f'{role}-buy-coverage.json').write_text(json.dumps({'complete': True, 'pages': 1}))
                event = {'tx_hash': 'SIGNATURE', 'token': {'address': 'MINT'}, 'event_type': 'buy',
                         'quote_address': flow.WSOL, 'quote_amount': '50', 'token_amount': '1000', 'timestamp': 1}
                events = [event, event, {**event, 'tx_hash': 'OTHER', 'quote_address': 'USDC'}] if role == 'WHALE' else []
                (root / f'{role}-buys-0.json').write_text(json.dumps({'wallet': wallet, 'body': {'code': 0, 'data': {'activities': events}}}))
            events, _ = flow.read_buys(root, {'MINT': {}})
            self.assertEqual(len(events['MINT']), 1)
            self.assertEqual(events['MINT'][0]['sol'], 50)

    def test_rank_correlation_handles_ties_and_constant_features(self):
        self.assertAlmostEqual(flow.spearman([(1, 2), (1, 2), (3, 4), (4, 5)]), 1)
        self.assertIsNone(flow.spearman([(1, 2), (1, 3), (1, 4)]))


if __name__ == '__main__':
    unittest.main()
