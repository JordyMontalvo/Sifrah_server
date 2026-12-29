const test = require("node:test");
const assert = require("node:assert");
const { ORDER_CODE, orderYear, formatOrderCode, nextOrderCode } = require("../lib/orderTracking");

function fakeCounter(seqs = {}, annual = true) {
  return {
    seqs,
    async findOne() {
      return annual ? { _id: "orders-annual" } : null;
    },
    async findOneAndUpdate({ _id }, { $inc }) {
      const previous = _id in seqs ? { _id, seq: seqs[_id] } : null;
      seqs[_id] = (seqs[_id] || 0) + $inc.seq;
      return previous;
    },
  };
}

test("seis dígitos como mínimo y sin límite después de 999999", async () => {
  assert.equal(formatOrderCode(2026, 29), "SF-26-000029");
  const counter = fakeCounter({ "orders-2026": 999998 });
  const date = new Date("2026-06-01T12:00:00Z");
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push(await nextOrderCode(counter, date));
  assert.deepEqual(codes, ["SF-26-999999", "SF-26-1000000", "SF-26-1000001"]);
  assert.ok(codes.every((c) => ORDER_CODE.test(c)));
  assert.ok(!ORDER_CODE.test("SF-02750"));
});

test("antes de regularizar sigue el correlativo anterior", async () => {
  const counter = fakeCounter({ orders: 2750 }, false);
  assert.equal(await nextOrderCode(counter, new Date("2026-12-29T12:00:00Z")), "SF-02751");
  assert.deepEqual(counter.seqs, { orders: 2751 });
});

test("el año cambia a medianoche de Lima y el correlativo reinicia", async () => {
  const counter = fakeCounter({ "orders-2026": 6211 });
  assert.equal(orderYear("2027-01-01T04:59:59.999Z"), 2026);
  assert.equal(await nextOrderCode(counter, new Date("2027-01-01T04:59:59.999Z")), "SF-26-006212");
  assert.equal(await nextOrderCode(counter, new Date("2027-01-01T05:00:00Z")), "SF-27-000001");
});

test("reintenta si dos compras crean el contador del año a la vez", async () => {
  const counter = fakeCounter();
  const real = counter.findOneAndUpdate;
  let calls = 0;
  counter.findOneAndUpdate = async (...args) => {
    if (++calls === 1) {
      counter.seqs["orders-2027"] = 1;
      throw Object.assign(new Error("duplicate key"), { code: 11000 });
    }
    return real(...args);
  };
  assert.equal(await nextOrderCode(counter, new Date("2027-02-01T12:00:00Z")), "SF-27-000002");
});
