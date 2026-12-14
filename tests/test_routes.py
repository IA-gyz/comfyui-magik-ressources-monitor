"""Route-level tests for the pack's __init__.py against fake server/aiohttp modules."""
import asyncio
import importlib
import importlib.util
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

PACK = Path(__file__).parents[1]


def load_route_module():
    captured = {}

    def get_decorator(path):
        def deco(fn):
            captured['path'] = path
            captured['handler'] = fn
            return fn
        return deco

    server = types.ModuleType('server')
    server.PromptServer = types.SimpleNamespace(
        instance=types.SimpleNamespace(routes=types.SimpleNamespace(get=get_decorator)))

    aiohttp = types.ModuleType('aiohttp')
    web = types.ModuleType('aiohttp.web')

    def json_response(obj, headers=None, status=200):
        return types.SimpleNamespace(status=status, body=obj, headers=headers or {})

    web.json_response = json_response
    aiohttp.web = web

    names = ('server', 'aiohttp', 'aiohttp.web', 'mrm_route_test', 'mrm_route_test.monitor')
    saved = {name: sys.modules.get(name) for name in names}
    sys.modules['server'] = server
    sys.modules['aiohttp'] = aiohttp
    sys.modules['aiohttp.web'] = web
    try:
        # Load the pack's __init__.py as a package so its relative
        # `from .monitor import ...` resolves against the pack directory.
        spec = importlib.util.spec_from_file_location(
            'mrm_route_test', PACK / '__init__.py',
            submodule_search_locations=[str(PACK)])
        module = importlib.util.module_from_spec(spec)
        sys.modules['mrm_route_test'] = module
        spec.loader.exec_module(module)
    finally:
        for name, previous in saved.items():
            if previous is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = previous
    return module, captured


class FakeSampler:
    def __init__(self, outer):
        self.outer = outer

    def snapshot(self, disk='', interval=None):
        self.outer.calls.append((disk, interval))
        if disk == '/bad':
            raise ValueError('disk must be one of the available mount points')
        if disk == '/boom':
            raise RuntimeError('hardware failure')
        return {'cpu': 1, 'ram': None, 'gpus': [], 'errors': {},
                'gpu_available': False, 'disk': None, 'mounts': ['/']}


class RouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module, cls.captured = load_route_module()

    def setUp(self):
        self.calls = []
        patcher = patch.object(self.module, 'sampler', FakeSampler(self))
        patcher.start()
        self.addCleanup(patcher.stop)

    def request(self, query):
        return types.SimpleNamespace(query=query)

    def test_route_is_registered(self):
        self.assertEqual(self.captured['path'], '/magik_resources/status')

    def test_valid_request_returns_snapshot_and_forwards_interval(self):
        result = asyncio.run(self.captured['handler'](self.request({'interval': '2', 'disk': ''})))
        self.assertEqual(result.status, 200)
        self.assertEqual(result.headers['Cache-Control'], 'no-store')
        self.assertEqual(result.body['cpu'], 1)
        # The validated interval must reach the sampler, not be discarded.
        self.assertEqual(self.calls, [('', 2.0)])

    def test_missing_interval_defaults_to_one(self):
        asyncio.run(self.captured['handler'](self.request({'disk': ''})))
        self.assertEqual(self.calls, [('', 1.0)])

    def test_invalid_interval_is_400(self):
        result = asyncio.run(self.captured['handler'](self.request({'interval': 'nan'})))
        self.assertEqual(result.status, 400)
        self.assertIn('error', result.body)
        self.assertEqual(self.calls, [])

    def test_invalid_mount_is_400(self):
        result = asyncio.run(self.captured['handler'](self.request({'interval': '1', 'disk': '/bad'})))
        self.assertEqual(result.status, 400)
        self.assertIn('mount points', result.body['error'])

    def test_sampling_failure_is_503(self):
        result = asyncio.run(self.captured['handler'](self.request({'interval': '1', 'disk': '/boom'})))
        self.assertEqual(result.status, 503)
        self.assertIn('error', result.body)


if __name__ == '__main__':
    unittest.main()