import { applyLogic, MAX_DEPTH, MAX_NODES, safeLogic, UnsupportedOperatorError, LogicLimitError } from '../core/forms/jsonlogic';

describe('JSONLogic safe subset (PHASE6_CONTRACT §0)', () => {
  const d = { amount: 6000, tags: ['a', 'b'], name: 'Asha', nested: { x: 2 }, items: [{ q: 1 }, { q: 3 }] };
  it.each([
    [{ '>': [{ var: 'amount' }, 5000] }, true],
    [{ var: 'nested.x' }, 2],
    [{ var: ['missing', 7] }, 7],
    [{ missing: ['amount', 'nope'] }, ['nope']],
    [{ '==': [1, '1'] }, true],
    [{ '===': [1, '1'] }, false],
    [{ '!=': [null, 0] }, true],
    [{ and: [true, 0] }, 0],
    [{ or: [0, 'x'] }, 'x'],
    [{ '!': [[]] }, true],
    [{ '!!': [['a']] }, true],
    [{ if: [false, 'a', true, 'b', 'c'] }, 'b'],
    [{ in: ['a', { var: 'tags' }] }, true],
    [{ in: ['sh', { var: 'name' }] }, true],
    [{ '+': [1, '2', 3] }, 6],
    [{ '-': [5] }, -5],
    [{ '/': [9, 3] }, 3],
    [{ '%': [7, 4] }, 3],
    [{ min: [3, 1, 2] }, 1],
    [{ max: [3, 1, 2] }, 3],
    [{ cat: ['a', null, 1] }, 'a1'],
    [{ substr: ['beatplan', 4] }, 'plan'],
    [{ substr: ['beatplan', 0, -4] }, 'beat'],
    [{ merge: [[1], 2, [3]] }, [1, 2, 3]],
    [{ some: [{ var: 'items' }, { '>': [{ var: 'q' }, 2] }] }, true],
    [{ all: [{ var: 'items' }, { '>': [{ var: 'q' }, 2] }] }, false],
    [{ none: [{ var: 'items' }, { '>': [{ var: 'q' }, 5] }] }, true],
    [{ '<': [1, 2, 3] }, true],
    [{ daysBetween: ['2026-12-01', '2026-12-15'] }, 14],
  ])('%j → %j', (logic, out) => {
    expect(applyLogic(logic, d)).toEqual(out);
  });

  it('today comes from the context', () => {
    expect(applyLogic({ today: [] }, {}, { today: '2026-12-15' })).toBe('2026-12-15');
  });

  it('rejects unknown operators with the path (no eval)', () => {
    expect(() => applyLogic({ and: [true, { eval: ['1'] }] }, {})).toThrow(UnsupportedOperatorError);
    try {
      applyLogic({ and: [true, { method: ['x'] }] }, {});
    } catch (e) {
      expect((e as UnsupportedOperatorError).path).toBe('/and/1/method');
    }
    expect(safeLogic({ eval: [] }, {}, false)).toBe(false);
  });

  it('never walks the prototype chain', () => {
    expect(applyLogic({ var: '__proto__' }, {})).toBeNull();
    expect(applyLogic({ var: 'constructor.name' }, {})).toBeNull();
  });

  it('enforces depth and node limits', () => {
    let deep: unknown = 1;
    for (let i = 0; i <= MAX_DEPTH + 1; i++) deep = { '!!': [deep] };
    expect(() => applyLogic(deep, {})).toThrow(LogicLimitError);
    const wide = { '+': Array.from({ length: MAX_NODES + 1 }, () => 1) };
    expect(() => applyLogic(wide, {})).toThrow(LogicLimitError);
  });
});
