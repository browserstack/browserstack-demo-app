// Deterministic HTTP run against the API SUT (sut/api).
//
// Every count Load Testing reports for this run is known before it starts; teardown prints the
// SUT's own counts for the run so the two can be compared.
//
// Design:
//   mix      constant arrival rate 20/s for 60 s = 1200 requests to /mix?weights=200:90,404:5,500:5
//            -> 1080 x 200, 60 x 404, 60 x 500 (every 20 requests hold 18/1/1). k6 can start one
//            extra iteration at the boundary; it is a 200, so the error counts do not move.
//   faults   1 VU, 10 iterations: 5 x /fault/reset + 5 x /fault/empty -> 10 "Non-HTTP Error"
//            (status 0) rows.
//   checks   1 VU, 10 iterations of /http/200 whose check fails on purpose: LT counts errors by
//            status code only, so these must add 0 errors.
// Expected in LT: 1220 requests (1221 with the boundary iteration); errors = 60 + 60 + 10 = 130; 404 x 60, 500 x 60, code 0 x 10.
//
// Run locally (SUT on the host):
//   docker run --rm --add-host=host.docker.internal:host-gateway -v "$PWD:/w" -w /w \
//     grafana/k6:2.2.0 run status-deterministic.js
// Against a deployed SUT: -e SUT_API=https://api.bstackdemo.com

import http from 'k6/http';
import { check } from 'k6';

const API = (__ENV.SUT_API || 'http://host.docker.internal:8080').replace(/\/+$/, '');
// The init context runs once per VU, so a Date.now() id here would differ between setup() and
// the scenario VUs: setup() picks the id once and every scenario reads it from its data.
const RUN = __ENV.SUT_RUN || `k6-${Date.now()}`;
const tagFor = (run) => ({ headers: { 'x-sut-run': run } });

export const options = {
  scenarios: {
    mix: { executor: 'constant-arrival-rate', rate: 20, timeUnit: '1s', duration: '60s', preAllocatedVUs: 20, exec: 'mix' },
    faults: { executor: 'per-vu-iterations', vus: 1, iterations: 10, exec: 'faults' },
    checks: { executor: 'per-vu-iterations', vus: 1, iterations: 10, exec: 'failingChecks' },
  },
};

export function setup() {
  http.post(`${API}/reset?run=${RUN}`);
  return { run: RUN };
}

export function mix(data) {
  http.get(`${API}/mix?weights=200:90,404:5,500:5`, tagFor(data.run));
}

export function faults(data) {
  const path = __ITER % 2 === 0 ? '/fault/reset' : '/fault/empty';
  http.get(`${API}${path}`, tagFor(data.run));
}

export function failingChecks(data) {
  const res = http.get(`${API}/http/200`, tagFor(data.run));
  check(res, { 'deliberately failing check (must not count as an LT error)': (r) => r.status === 201 });
}

export function teardown({ run }) {
  const s = http.get(`${API}/stats?run=${run}`).json();
  console.log(`SUT counts for run ${run}: requests=${s.requests} status=${JSON.stringify(s.status)} faults=${JSON.stringify(s.faults)}`);
}
