const { test } = require('node:test');
const assert = require('node:assert');
const { isNewer } = require('../scripts/update-baileys');

test('isNewer compares stable versions', () => {
    assert.strictEqual(isNewer('7.0.2', '7.0.1'), true);
    assert.strictEqual(isNewer('7.1.0', '7.0.9'), true);
    assert.strictEqual(isNewer('8.0.0', '7.9.9'), true);
    assert.strictEqual(isNewer('7.0.1', '7.0.1'), false);
    assert.strictEqual(isNewer('7.0.0', '7.0.1'), false);
    assert.strictEqual(isNewer('6.9.9', '7.0.0'), false);
});
