// elk-rs v0.12.7의 Layered 모델 세 개를 실행하고 레코드와 코어 입력을 만든다.
// 사용: node examples/elk-rs-layered/collect.mjs <elk-rs 체크아웃 경로>
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { recordId } from '../../src/record.ts';

const commit = 'b2732b3488d41a5e7062c07f593dfb3fd5785b38';
const repository = 'https://github.com/openedges/elk-rs';
if (!process.argv[2]) throw new Error('사용: node collect.mjs <elk-rs 체크아웃 경로>');
const target = resolve(process.argv[2]);
const here = import.meta.dirname;
const lens = join(target, '.unfold-lens');
const git = (...args) => execFileSync('git', ['-C', target, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });

// 대상은 그 커밋의 git 저장소이고, 추적되지 않는 파일을 포함해 변경이 없어야 한다.
const status = () => git('status', '--porcelain', '--ignored').split('\n')
  .filter(line => line && line !== '!! .unfold-lens/');
if (git('rev-parse', 'HEAD').trim() !== commit) throw new Error(`대상의 HEAD가 ${commit}이 아니다.`);
const before = status();
const uncommitted = before.filter(line => !line.startsWith('!!'));
if (uncommitted.length) throw new Error(`대상에 커밋되지 않은 변경이 있다.\n${uncommitted.join('\n')}`);
mkdirSync(lens, { recursive: true });
writeFileSync(join(lens, '.gitignore'), '*\n');

const records = new Map();
const record = fields => {
  const id = recordId(fields);
  records.set(id, { id, ...fields });
  return id;
};

// 레코드는 주소다. 만들 때 그 주소가 커밋에 실제로 있는지 확인한다.
const fileAt = path => git('show', `${commit}:${path}`);
function source(kind, path, lines, limits = []) {
  const text = fileAt(path);
  const count = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  if (lines && !(1 <= lines[0] && lines[0] <= lines[1] && lines[1] <= count)) {
    throw new Error(`${path}에 ${lines[0]}~${lines[1]}줄이 없다.`);
  }
  const url = `${repository}/blob/${commit}/${path}${lines ? `#L${lines[0]}-L${lines[1]}` : ''}`;
  return record({ kind, commit, at: { path, ...(lines && { lines }), url }, limits });
}

const versions = {
  cargo: execFileSync('cargo', ['--version'], { cwd: target, encoding: 'utf8' }).trim(),
  node: process.version,
};
const made = [];

/** 도구를 한 번 실행하고 산출 레코드를 남긴다. 실행의 표준 출력과 오류는 process/에 둔다. */
function execute(kind, where, argv, { env = {}, from, limits = [] } = {}) {
  const stamp = () => new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const place = at => (kind === 'build'
    ? `build/${commit}/${where.configuration}` : `runs/${commit}/${where.scenario}/${at}`);
  let startedAt = stamp();
  while (kind === 'run' && existsSync(join(lens, place(startedAt)))) {
    execFileSync('sleep', ['1']);
    startedAt = stamp();
  }
  const directory = place(startedAt);
  const [tool, ...args] = argv;
  const result = spawnSync(tool === 'node' ? process.execPath : tool, args,
    { cwd: target, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (result.error) throw result.error;
  if (kind === 'build' && result.status !== 0) throw new Error(`빌드 실패: ${argv.join(' ')}\n${result.stderr}`);
  if (kind === 'run') {
    mkdirSync(join(lens, directory, 'process'), { recursive: true });
    writeFileSync(join(lens, directory, 'process', 'stdout'), result.stdout);
    writeFileSync(join(lens, directory, 'process', 'stderr'), result.stderr);
    made.push(directory);
  }
  const at = { tool, version: versions[tool], command: argv, exitCode: result.status, startedAt, directory, ...where, env };
  return { id: record({ kind, commit, at, ...(from && { from }), limits }), stdout: result.stdout, stderr: result.stderr,
    exitCode: result.status };
}

// 빌드 산출물도 대상의 소스 트리가 아니라 .unfold-lens/ 아래에 둔다.
const env = { CARGO_TARGET_DIR: `.unfold-lens/build/${commit}/default` };
const addonBuild = execute('build', { configuration: 'default' },
  ['cargo', 'build', '--locked', '-p', 'org-eclipse-elk-napi'], { env });
const testBuild = execute('build', { configuration: 'default' },
  ['cargo', 'test', '--locked', '--no-run', '-p', 'org-eclipse-elk-graph-json', '--test', 'all'], { env });
const addon = `${env.CARGO_TARGET_DIR}/debug/liborg_eclipse_elk_napi.${process.platform === 'darwin' ? 'dylib' : 'so'}`;
const layout = "const m={exports:{}};process.dlopen(m,require('node:path').resolve(process.argv[1]));"
  + "process.stdout.write(m.exports.layout_json(require('node:fs').readFileSync(process.argv[2],'utf8'),'{}'))";

const testFile = 'plugins/org.eclipse.elk.graph.json/tests/all/layered_java_parity_fixtures_test.rs';
const definition = source('code', testFile, [681, 704]);
const once = ['이 실행 한 번의 출력이다.'];

/** 모델 하나를 배포 경로(N-API)와 원본 Rust 테스트로 실행하고 기준값과 비교한다. */
function collect(model) {
  const scenario = model.replaceAll('_', '-');
  const inputPath = `tests/layered_java_parity/${model}.input.json`;
  const expectedPath = `tests/layered_java_parity/${model}.expected.json`;
  const input = source('code', inputPath);
  const expected = source('code', expectedPath);

  const run = execute('run', { scenario }, ['node', '-e', layout, addon, inputPath], { from: addonBuild.id, limits: once });
  if (run.exitCode !== 0) throw new Error(`${model} 실행 실패\n${run.stderr}`);
  const actual = JSON.parse(run.stdout);
  const observe = pointer => {
    const found = pointer.split('/').slice(1).reduce((value, key) => value?.[key], actual);
    if (found === undefined) throw new Error(`${model}의 출력에 ${pointer}가 없다.`);
    return record({ kind: 'observation', commit, at: { file: 'process/stdout', pointer }, from: run.id, limits: once });
  };
  const output = observe('');
  const condition = `${model}.input.json, 전역 옵션 {}`;
  const parity = record({ kind: 'verdict', commit,
    criterion: { kind: 'parity', label: `${model}.expected.json과 파싱한 JSON 전체 비교` },
    condition, evidenceIds: [output, expected, input],
    outcome: isDeepStrictEqual(JSON.parse(fileAt(expectedPath)), actual) ? 'pass' : 'fail',
    from: run.id, limits: ['Java를 다시 실행하지 않았다. 기대값은 대상 커밋에 저장된 파일이다.'] });

  const name = `layered_java_parity_fixtures_test::${model}`;
  const test = execute('run', { scenario },
    ['cargo', 'test', '--locked', '-p', 'org-eclipse-elk-graph-json', '--test', 'all', name],
    { env, from: testBuild.id, limits: ['이 모델의 테스트 하나만 실행했다. 나머지 테스트는 걸러졌다.'] });
  const lines = test.stdout.split('\n');
  const resultLine = lines.findIndex(line => line.startsWith('test ') && line.includes(name)) + 1;
  if (!resultLine || !/^test result: \w+\. 1 passed; 0 failed|^test result: \w+\. 0 passed; 1 failed/m.test(test.stdout)) {
    throw new Error(`${name}의 결과를 읽지 못했다.\n${test.stdout}\n${test.stderr}`);
  }
  const testOutput = record({ kind: 'observation', commit,
    at: { file: 'process/stdout', lines: [resultLine, resultLine] }, from: test.id, limits: once });
  const rust = record({ kind: 'verdict', commit,
    criterion: { kind: 'parity', label: '원본 Rust 테스트의 DOM 및 layout_json 기하 정보 비교' },
    condition: `${model} fixture, cargo test`, evidenceIds: [testOutput, expected, definition], definitionId: definition,
    outcome: test.exitCode === 0 && lines[resultLine - 1].endsWith('... ok') ? 'pass' : 'fail',
    from: test.id, limits: ['테스트는 기하 정보만 Java 기대값과 비교한다.'] });
  return { model, input, expected, actual, observe, output, condition, parity, rust };
}

const bound = collect('coffman_graham_layer_bound');
const south = collect('edge_section_end_point_source_south');
const order = collect('coffman_graham_in_layer_order');

// 여기부터는 사람이 읽고 정한 연결이다. 도구가 만든 레코드를 가리키기만 한다.
const metaData = 'plugins/org.eclipse.elk.alg.layered/src/org/eclipse/elk/alg/layered/options/layered_meta_data_provider.rs';
const layerBoundOption = source('doc', metaData, [537, 547]);
const endPointCase = source('doc', testFile, [24, 25], ['테스트 모듈의 문서 주석이다. 별도의 설계 문서가 아니다.']);
const boundImpl = source('code',
  'plugins/org.eclipse.elk.alg.layered/src/org/eclipse/elk/alg/layered/p2layers/coffman_graham_layerer.rs', [195, 213]);
const southImpl = source('code',
  'plugins/org.eclipse.elk.graph.json/src/org/eclipse/elk/graph/json/json_importer.rs', [1612, 1637]);

// 끝점이 놓인 노드 경계로 포트의 면을 읽는다. 입력과 출력에 같은 규칙을 쓴다.
const side = (point, node) => (point.y === node.y ? 'NORTH' : point.y === node.y + node.height ? 'SOUTH'
  : point.x === node.x ? 'WEST' : point.x === node.x + node.width ? 'EAST' : undefined);
const startOf = graph => [graph.edges[0].sections[0].startPoint, graph.children[0]];
const [givenStart, givenNode] = startOf(JSON.parse(fileAt(`tests/layered_java_parity/${south.model}.input.json`)));
const [start, node] = startOf(south.actual);
const southStart = south.observe('/edges/0/sections/0/startPoint');
const southNode = south.observe('/children/0');
const southConformance = record({ kind: 'verdict', commit,
  criterion: { kind: 'specification', specificationId: endPointCase },
  condition: south.condition, evidenceIds: [southStart, southNode, south.input],
  outcome: side(givenStart, givenNode) !== undefined && side(givenStart, givenNode) === side(start, node) ? 'pass' : 'fail',
  from: records.get(southStart).from,
  limits: ['이 입력 하나에서 확인했다. 다른 면과 간선의 대상 쪽 끝은 확인하지 않았다.',
    '출력에는 새 포트가 나오지 않는다. 간선 시작점이 놓인 노드 경계로 면을 판단했다.'] });

const behaviors = [
  { id: bound.model, label: 'Coffman–Graham 계층 배치' },
  { id: south.model, label: '노드 아래쪽에서 출발하는 간선 배치' },
  { id: order.model, label: 'Coffman–Graham 레이어 안의 노드 순서' },
];
const links = [];
const link = (behaviorId, name, kind, targetId, confidence, evidenceIds, reason) =>
  links.push({ id: `${behaviorId}-${name}`, behaviorId, kind, targetId, confidence, evidenceIds, reason });
const position = item => `${item.id}=(${item.x}, ${item.y})`;
for (const item of [bound, south, order]) {
  link(item.model, 'verification', 'verification', item.parity, 'confirmed', [item.output, item.expected],
    '빌드한 N-API가 돌려준 JSON을 같은 커밋의 Java 기대 JSON과 파싱한 뒤 구조와 값으로 비교했다.');
  link(item.model, 'rust-verification', 'verification', item.rust, 'confirmed', [definition],
    '원본 테스트를 이 모델 하나로 실행했고 DOM과 layout_json의 기하 대조 결과가 기록됐다.');
  link(item.model, 'check', 'check', definition, 'confirmed', [definition, item.input],
    '이 테스트가 모델을 배치하고 Java 기대값과 기하 정보를 비교한다.');
}
link(bound.model, 'implementation', 'implementation', boundImpl, 'inferred', [boundImpl, bound.input],
  '입력이 COFFMAN_GRAHAM을 선택하고 이 소스가 해당 레이어링을 구현한다. 내부 호출을 계측하지는 않았다.');
link(bound.model, 'observation', 'observation', bound.observe('/children'), 'confirmed', [bound.output],
  `원본 모델로 실행한 노드의 좌표는 ${bound.actual.children.map(position).join(', ')}이다.`);
link(bound.model, 'spec-candidate', 'specification', layerBoundOption, 'inferred', [layerBoundOption, bound.input],
  'Layer Bound 옵션의 뜻은 문서화돼 있지만 이 모델은 상한을 명시하지 않으며 이 비교는 내부 레이어별 개수를 직접 검사하지 않는다.');
link(south.model, 'implementation', 'implementation', southImpl, 'inferred', [southImpl, south.input],
  '모델은 기존 edge section의 시작 좌표를 사용하고 이 함수가 해당 필드를 읽는다. 내부 호출이나 최종 좌표를 결정한 분기는 계측하지 않았다.');
link(south.model, 'observation', 'observation', southStart, 'confirmed', [southStart, southNode],
  `원본 모델로 실행한 ab의 시작점은 (${start.x}, ${start.y})이고 노드 a는 (${node.x}, ${node.y})에서 너비 ${node.width}, 높이 ${node.height}다.`);
link(south.model, 'specification', 'specification', endPointCase, 'confirmed', [endPointCase, south.input],
  '문서 주석이 조건(포트 없는 간선, 포트 면이 고정된 노드)과 요구(입력의 첫 section 끝점이 새 포트의 면을 정한다)를 적었고, 이 입력이 그 조건에 해당한다.');
link(south.model, 'conformance', 'verification', southConformance, 'confirmed', [southStart, southNode, south.input],
  '입력의 시작점이 놓인 노드 a의 면과 출력의 시작점이 놓인 면을 같은 규칙으로 읽어 비교했다.');
link(order.model, 'observation', 'observation', order.observe('/children'), 'confirmed', [order.output],
  `원본 모델로 실행한 노드의 좌표는 ${order.actual.children.map(position).join(', ')}이다.`);

const fixtures = model => [`tests/layered_java_parity/${model}.input.json`, `tests/layered_java_parity/${model}.expected.json`];
const everySpecification = ['대상 커밋의 모델별 동작 명세 전수'];
// 범위를 끝까지 읽은 것은 세 번째 동작뿐이다. 이 범위 밖에 명세가 없다는 뜻은 아니다.
const orderScope = ['README.md', 'crates/elk-layout/README.md', `${testFile}#L1-L132`, `${metaData}#L537-L547`,
  fixtures(order.model)[0]];
const specificationSearches = [
  { behaviorId: bound.model, planned: everySpecification,
    inspected: ['crates/elk-layout/README.md', ...fixtures(bound.model), testFile, metaData], state: 'partial' },
  { behaviorId: south.model, planned: everySpecification,
    inspected: ['crates/elk-layout/README.md', ...fixtures(south.model), testFile], state: 'partial' },
  { behaviorId: order.model, planned: orderScope, inspected: orderScope, state: 'complete' },
];

// 출력 위치를 돌릴 수 없는 도구가 있었다면 여기서 드러난다. 지우지 않고 멈춘다.
const outside = status().filter(line => !before.includes(line));
if (outside.length) throw new Error(`실행이 .unfold-lens/ 밖을 바꿨다.\n${outside.join('\n')}`);

mkdirSync(join(lens, 'records', commit), { recursive: true });
for (const item of records.values()) {
  writeFileSync(join(lens, 'records', commit, `${item.id}.json`), `${JSON.stringify(item, null, 2)}\n`);
}
// 예제에는 코어 입력과, 관찰이 가리키는 실행 산출물만 옮긴다.
rmSync(join(here, 'runs'), { recursive: true, force: true });
for (const directory of made) cpSync(join(lens, directory), join(here, directory), { recursive: true });
const all = [...records.values()];
writeFileSync(join(here, 'review-input.json'), `${JSON.stringify({ commit, behaviors,
  evidence: all.filter(item => item.kind !== 'verdict'), verifications: all.filter(item => item.kind === 'verdict'),
  links, specificationSearches }, null, 2)}\n`);
console.log(`레코드 ${all.length}개, 실행 ${made.length}번. 대상의 ${lens}와 ${here}에 썼다.`);
