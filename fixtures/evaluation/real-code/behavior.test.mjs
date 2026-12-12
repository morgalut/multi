/** Trusted fixed test file. Run only after strict proposal AST validation in the approved execution environment. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clampQuantity} from './quantity.mjs';
import {shippingFee} from './shipping.mjs';
test('quantity boundaries and fractional preservation',()=>{for(const [input,expected] of [[-3,0],[0,0],[4.5,4.5],[13,10]])assert.equal(clampQuantity(input),expected);});
test('shipping threshold is inclusive',()=>{for(const [input,expected] of [[0,5],[49.99,5],[50,0],[50.01,0]])assert.equal(shippingFee(input),expected);});
