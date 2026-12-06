// The cases for tools/test_js.sh: what the tutor is told (its system prompt and the context block sent
// with each message) and how the tutor's markup is parsed. Runs in macOS's JavaScriptCore (jsc), with
// just enough stand-ins for the browser. Prints each case's output after a "@@@ case <name>" line.
const ROOT = globalThis.arguments[0]; // jsc puts the arguments after "--" here
// Stand-ins for the browser: the scripts use window.ACT and call document.addEventListener at load.
globalThis.window = globalThis;
globalThis.document = { addEventListener() {}, querySelector: () => null };

const roadmaps = JSON.parse(readFile(`${ROOT}/curriculum/roadmaps.json`));
const maya = JSON.parse(readFile(`${ROOT}/web/characters/maya/character.json`));
window.ACT_ROADMAPS = roadmaps;
window.ACT_CHARACTERS = [maya];
for (const name of ['native', 'characters', 'prompts', 'chat']) load(`${ROOT}/web/js/${name}.js`);
ACT.ROADMAPS = roadmaps;

const cases = {};
const R = roadmaps;

cases['system-c-beginner'] = ACT.prompts.system('c', R.c, R.c.lessons, '', 'beginner');
cases['system-nes-intermediate'] = ACT.prompts.system('nes', R.nes, R.nes.lessons, '', 'intermediate');
cases['system-m68k-expert-maya'] = ACT.prompts.system(
  'm68k',
  R.m68k,
  R.m68k.lessons,
  ACT.characters.rolePrompt(maya, 'Call me Captain.'),
  'expert',
);

const lesson = R.c.lessons[2];
cases['context-c-lesson-3'] = ACT.prompts.context({
  track: R.c,
  trackId: 'c',
  lessons: R.c.lessons.concat([{ id: 'c-x1', title: 'Extra practice', goals: ['practice loops'], added: true }]),
  lesson,
  index: 2,
  total: R.c.lessons.length + 1,
  status: 'in progress',
  files: {
    'main.c': '#include <stdio.h>\n\nint main(void) {\n    int x = 3;\n    printf("%d\\n", x);\n    return 0;\n}\n',
    'notes.h': '',
  },
  activeFile: 'main.c',
  cursor: { line: 4, column: 5 },
  selection: { file: 'main.c', startLine: 4, endLine: 5, text: '    int x = 3;\n    printf("%d\\n", x);' },
  runSummary: 'Last build/run (just now):\nBuilt OK.\nProgram exit code: 0',
  done: ['c-01', 'c-02'],
  learnerName: 'Ashley',
});

// Long files: the open one is sent whole, the others share what's left, and one past that is only named.
{
  const ctx = ACT.prompts.context({
    track: R.c,
    trackId: 'c',
    lessons: R.c.lessons,
    lesson,
    index: 2,
    total: R.c.lessons.length,
    status: 'in progress',
    files: { 'a.c': 'a\n'.repeat(20000), 'b.c': 'b\n'.repeat(20000), 'c.c': 'c\n'.repeat(20000), 'd.c': 'd\n' },
    activeFile: 'c.c',
    cursor: { line: 1, column: 1 },
  });
  cases['context-long-files'] = ctx
    .split('\n')
    .filter((l) => /^===|truncated|not sent/.test(l))
    .concat([
      `sent of the files: ${['a', 'b', 'c', 'd'].map((x) => (ctx.match(new RegExp(`\\| ${x}$`, 'gm')) || []).length * 2).join(' + ')} characters`,
    ])
    .join('\n');
}

const replies = {
  plain: 'Hello! **Welcome** to C.\n\n- one\n- two',
  everything:
    '<act:emote name="cheerful"/>Here it is:\n\n```c file=main.c apply=auto\nint main(void) { return 0; }\n```\n\n' +
    '<act:highlight lines="1" note="the start" color="green"/> Now run it. <act:run/>\n<act:sfx name="realization"/>',
  snippet: 'A snippet:\n\n```c\nint x;\n```\n',
  'tag-inside-code': '```c file=a.c\n// <act:run/> is not a tag here\n```\n',
  lessons:
    '<act:lesson id=\'c-04\'/> <act:complete id=c-03/> <act:add-lesson after="c-05" title="Loops again" goals="one; two"/>',
  'replace-lines': '```c file=main.c lines=3-5\n    return 1;\n```',
  'closing-tag': 'Hi <act:emote name="Laugh"></act:emote> there',
  'clear-highlights': '<act:highlight clear="true"/>Cleared.',
  'tag-in-inline-code': 'To run code, the tutor writes `<act:run/>` in its reply.',
};
for (const [name, text] of Object.entries(replies)) {
  cases[`parse-${name}`] = JSON.stringify(ACT.chat.parse(text, false), null, 1);
}
cases['parse-streaming'] = JSON.stringify(
  ACT.chat.parse('Writing it now:\n\n```c file=main.c apply=auto\nint main(void) {\n<act:emo', true),
  null,
  1,
);

// Only a picture written into the text is used as your avatar (settings.json can be edited by hand).
cases['avatar-picture-check'] = [
  'data:image/png;base64,iVBORw0KGgo=',
  'data:image/jpeg;base64,/9j/4AAQ',
  'data:image/png;base64,AAAA" onerror="alert(1)',
  'data:image/svg+xml;base64,PHN2Zz4=',
  'https://example.com/me.png',
  'javascript:alert(1)',
  '',
  null,
  42,
]
  .map((s) => `${JSON.stringify(s)} -> ${ACT.util.imageData(s) ? 'used' : 'ignored'}`)
  .join('\n');

for (const [name, out] of Object.entries(cases)) print(`@@@ case ${name}\n${out}`);
