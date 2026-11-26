import test from 'node:test';
import assert from 'node:assert/strict';
import config from '../config.cjs';
test('ports accept valid overrides and reject invalid settings',()=>{
    assert.equal(config.port(undefined,17421),17421);
    assert.equal(config.port('17422',17421),17422);
    for(const value of ['','0','65536','3.5','x']) assert.throws(()=>config.port(value,17421));
});
