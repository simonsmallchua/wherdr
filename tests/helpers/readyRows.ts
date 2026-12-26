// A whole answer of READY_SCRIPT to its arguments (`argv` of machine.exec): the rows a test
// gives, then a passing one for each other check it was asked for, and its last line.
export function readyRows(argv: string[], given: string) {
  const [, , , gh, , relay, ...programs] = argv.slice(4), rows = given.split('\n').filter(l => l && l !== 'end')
  const asked = ['clone', 'fetch', 'push', ...(gh === '1' ? ['gh'] : []), ...(relay === '1' ? ['relay'] : []), ...programs.map(p => `agent:${p}`), 'pm', 'disk']
  return [...rows, ...asked.filter(id => !rows.some(r => r.startsWith(`${id} `))).map(id => `${id} ok ${id === 'disk' ? '9999999' : ''}`), 'end'].join('\n')
}
