const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { read, load } = require("./helpers/server_vm");

test("HUB bank reads require the signed-in account and return only saved bank contents", async () => {
	const item = { name: "coat", level: 7, stat_type: "int", l: "l" };
	const saved_item = {
		...item,
		grace: 12,
		o: "private-owner",
		oo: "private-original-owner",
		src: "private-source",
		gf: "private-giver",
		list: ["private-player"],
	};
	const user = {
		_id: "US_owner",
		password: "private-account-field",
		info: {
			gold: 1234,
			items0: [saved_item, null],
			items1: [],
			items47: [{ name: "hpot0", q: 10 }],
			items48: [item],
			rewards: ["private-reward-field"],
		},
	};
	let signed_in = user;
	const context = vm.createContext({
		console,
		Dev: false,
		get_user: async () => signed_in,
		gf: (entity, key, fallback) => (entity.info[key] === undefined ? fallback : entity.info[key]),
	});
	vm.runInContext(read("api.js"), context);
	load(context, "adventure_functions.js", ["user_to_server", "simplify_item"]);
	load(context, "common/handlers.js", ["handle_api_call", "send_json"]);
	async function request(body = {}, method = "POST") {
		let result;
		const res = {
			status() {
				return this;
			},
			set() {
				return this;
			},
			send(value) {
				result = value;
				return this;
			},
			end() {},
		};
		await context.handle_api_call({ params: { method: "load_bank" }, method, body, query: {} }, res);
		return JSON.parse(JSON.stringify(result));
	}
	const before = JSON.stringify(user);
	assert.deepEqual(await request(), {
		success: true,
		gold: 1234,
		packs: { items0: [item, null], items1: [], items47: [{ name: "hpot0", q: 10 }] },
	});
	assert.equal(JSON.stringify(user), before);
	assert.equal((await request({ user: { _id: "US_other" } })).reason, "invalid_field");
	assert.equal((await request({}, "GET")).reason, "invalid_method");
	signed_in = null;
	assert.equal((await request()).reason, "not_logged_in");
});

test("HUB bank ITEMS view combines identical saved items in item gallery order and SEARCH matches every word", () => {
	const G = require("./helpers/design");
	const context = vm.createContext({ G, object_sort: G.object_sort });
	load(context, "js/html.js", ["item_gallery_types", "item_gallery_type"]);
	load(context, "js/comm.js", ["comm_bank_groups", "comm_bank_match"]);
	const ring = { name: "strring", level: 3 },
		helmet = { name: "helmet", level: 8, p: "shiny" };
	const packs = {
		items0: [{ ...ring }, { name: "hpot1", q: 100 }, { name: "coat", level: 7, stat_type: "int" }, null],
		items1: [
			{ level: 3, name: "strring" },
			{ name: "hpot1", q: 50 },
			{ name: "strring", level: 2 },
		],
		items5: [{ ...helmet }, { name: "removed_item_name" }],
	};
	const before = JSON.stringify(packs);
	const groups = context.comm_bank_groups(packs);
	assert.deepEqual(
		Array.from(groups, (group) => [group.item.name, group.item.level || 0, group.count, group.packs.join()]),
		[
			["helmet", 8, 1, "items5"],
			["coat", 7, 1, "items0"],
			["strring", 3, 2, "items0,items1"],
			["strring", 2, 1, "items1"],
			["hpot1", 0, 150, "items0,items1"],
			["removed_item_name", 0, 1, "items5"],
		],
	);
	assert.equal(JSON.stringify(packs), before, "grouping must not change the saved items");
	const types = context.item_gallery_types();
	assert.equal(types[groups[0].type][0], "helmet");
	assert.equal(types[groups.at(-1).type][0], "", "unknown items go to the gallery's last category");
	for (const name in G.items) assert.equal(typeof context.item_gallery_type(types, G.items[name]), "number", name);

	const words = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);
	assert.equal(context.comm_bank_match(ring, words("ring str")), true);
	assert.equal(context.comm_bank_match(ring, words("Ring of Strength +3")), true);
	assert.equal(context.comm_bank_match(ring, words("ring +2")), false);
	assert.equal(context.comm_bank_match(ring, words("strring")), true);
	assert.equal(context.comm_bank_match(helmet, words("shiny helmet")), true);
	assert.equal(context.comm_bank_match({ name: "hpot1", q: 5 }, words("potion")), true);
	assert.equal(context.comm_bank_match({ name: "hpot1", q: 5 }, words("ring")), false);
	assert.equal(context.comm_bank_match({ name: "removed_item_name" }, words("removed")), true);
});
