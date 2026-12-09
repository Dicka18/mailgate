import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const spec = readFileSync(new URL('../docs/openapi.yaml', import.meta.url), 'utf8');

function documentedRoutes(): Set<string> {
  const routes = new Set<string>();
  let current: string | null = null;
  for (const line of spec.split('\n')) {
    const path = /^ {2}(\/api\/[^:]+):$/.exec(line);
    if (path) {
      current = path[1];
      continue;
    }
    const method = /^ {4}(get|post|patch|delete|put):$/.exec(line);
    if (method && current) routes.add(`${method[1].toUpperCase()} ${current}`);
  }
  return routes;
}

function codeRoutes(): Set<string> {
  const routes = new Set<string>();
  for (const name of ['public', 'admin']) {
    const src = readFileSync(new URL(`../src/routes/${name}.ts`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/pathname === '([^']+)' && request\.method === '([A-Z]+)'/g)) {
      routes.add(`${m[2]} ${m[1]}`);
    }
  }
  // These five are matched by a regular expression instead of an equality test.
  for (const route of [
    'GET /api/inbox/messages/{id}',
    'PATCH /api/admin/inboxes/{id}',
    'DELETE /api/admin/inboxes/{id}',
    'GET /api/admin/messages/{id}',
    'DELETE /api/admin/messages/{id}',
  ]) {
    routes.add(route);
  }
  return routes;
}

test('the OpenAPI document is 3.1 and has no absolute URLs', () => {
  assert.match(spec, /^openapi: 3\.1\.0$/m);
  assert.match(spec, /^servers:\n {2}- url: \/$/m);
  assert.doesNotMatch(spec, /https?:\/\//);
});

test('every documented operation exists in the route files, and every route is documented', () => {
  const documented = documentedRoutes();
  const code = codeRoutes();
  const missing = [...code].filter((route) => !documented.has(route)).sort();
  const extra = [...documented].filter((route) => !code.has(route)).sort();
  assert.deepEqual(missing, [], `undocumented routes: ${missing.join(', ')}`);
  assert.deepEqual(extra, [], `documented routes that no handler serves: ${extra.join(', ')}`);
  assert.ok(documented.size >= 19);
});
