"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const vm = require("node:vm");
const { Server } = require("socket.io");
const { io: connect } = require("socket.io-client");
const WebSocket = require("ws");
const { createParser } = require("../json_parser");
const msgpack = require("../msgpack_parser");
const browserParser = require("../../js/socket.io-msgpack-parser.min.js");
const { extract, read } = require("./helpers/server_vm");

const waitFor = (emitter, event) => once(emitter, event, { signal: AbortSignal.timeout(3000) });
const privateValue = "disconnect-test-private-sentinel";

async function fixture(t, options = {}) {
	const logs = [],
		errors = [],
		saves = [],
		clients = [];
	const c = vm.createContext({
		players: {},
		observers: {},
		sockets: {},
		dc_players: {},
		instances: { main: { players: {}, observers: {} } },
		server: { live: true },
		mode: {},
		limits: { calls: 100 },
		CC: {},
		region: "TEST",
		server_name: "Disconnect",
		is_pvp: false,
		gameplay: "normal",
		G: { version: 1 },
		B: { vision: [700, 500] },
		E: {},
		observer_map: "main",
		observer_x: 0,
		observer_y: 0,
		false_socket: {},
		round: Math.round,
		is_socket_allowed: () => true,
		add_call_cost() {},
		get_call_cost: () => 0,
		instance_is_frozen: () => false,
		broadcast_e() {},
		send_generated_maps() {},
		resume_instance() {},
		send_all_xy() {},
		broadcast_observer_enabled: () => false,
		server_information: { remember() {} },
		generated_entry: () => null,
		generated_disconnect: () => false,
		defeat_player() {},
		remove_entity_emit() {},
		pmap_remove() {},
		tavern_wheel_disconnect() {},
		tavern_slots_disconnect() {},
		tavern_poker_disconnect() {},
		server_log(message, important) {
			logs.push({ message, important });
		},
		log_trace(label, error) {
			errors.push({ label, error: String(error) });
		},
		sync_loop() {
			for (const player of Object.values(c.dc_players))
				saves.push({ id: player.real_id, x: player.x, y: player.y, moving: player.moving });
		},
	});
	vm.runInContext(read("node/logic/character_sessions.js"), c);
	vm.runInContext(extract(read("node/logic/instance_pause.js"), "instance_block_action"), c);
	vm.runInContext(extract(read("node/server_functions.js"), "delete_observer"), c);
	const source = read("node/server.js");
	vm.runInContext(["restore_state", "init_socket_io"].map((name) => extract(source, name)).join("\n"), c);
	if (options.looseLimit) {
		vm.runInContext(["is_socket_allowed", "disconnect_old_sockets"].map((name) => extract(source, name)).join("\n"), c);
		vm.runInContext(
			["get_ip_raw", "get_ip_server"].map((name) => extract(read("node/server_functions.js"), name)).join("\n"),
			c,
		);
	}
	const httpServer = http.createServer();
	const server = new Server(httpServer, {
		path: "/disconnect-test/",
		parser: options.msgpack ? msgpack.createParser({ maxPacketBytes: 64 * 1024 }) : createParser(),
		pingInterval: options.timeout ? 100 : 4000,
		pingTimeout: options.timeout ? 100 : 12000,
	});
	c.init_socket_io(server, options.msgpack ? 1 : 0);
	t.after(async () => {
		for (const client of clients) client.terminate ? client.terminate() : client.close();
		await new Promise((resolve) => server.close(resolve));
		assert.deepEqual(errors, [], "the real connection and disconnect handlers must complete without exceptions");
	});
	await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
	const address = `http://127.0.0.1:${httpServer.address().port}`;
	const connected = waitFor(server, "connection");
	let client;
	if (options.timeout) {
		client = new WebSocket(address.replace("http:", "ws:") + "/disconnect-test/?EIO=4&transport=websocket");
		client.on("message", (packet) => {
			// Join the Socket.IO namespace but deliberately leave Engine.IO pings unanswered.
			if (packet.toString().startsWith("0")) client.send("40");
		});
	} else {
		client = connect(address, {
			path: "/disconnect-test/",
			forceNew: true,
			reconnection: false,
			transports: [options.polling ? "polling" : "websocket"],
			...(options.msgpack ? { parser: browserParser } : {}),
			query: { fixture_private: privateValue },
			auth: { token: privateValue },
			extraHeaders: { Authorization: `Bearer ${privateValue}` },
		});
	}
	clients.push(client);
	const [socket] = await connected;
	if (!options.timeout) await waitFor(client, "connect");
	const player = {
		id: "Fixture",
		name: "Fixture",
		real_id: "CH_fixture",
		socket,
		map: "main",
		in: "main",
		x: 100,
		y: 200,
		moving: true,
		going_x: 9000,
		going_y: 200,
		bets: {},
		s: {},
		platform: options.platform || "steam",
		mainframe: !!options.mainframe,
	};
	if (options.observer) {
		const loaded = waitFor(socket, "loaded");
		client.emit("loaded", {});
		await loaded;
		assert.ok(c.observers[socket.id]);
	} else {
		// Publish an isolated player; account authentication and MongoDB are outside this test.
		c.players[socket.id] = c.instances.main.players[player.id] = player;
	}
	async function connectObserver() {
		const connected = waitFor(server, "connection");
		const client = connect(address, {
			path: "/disconnect-test/",
			forceNew: true,
			reconnection: false,
			transports: ["websocket"],
		});
		clients.push(client);
		const [socket] = await connected;
		await waitFor(client, "connect");
		const loaded = waitFor(socket, "loaded");
		client.emit("loaded", {});
		await loaded;
		return { client, socket };
	}
	return { c, server, client, socket, player, logs, saves, connectObserver };
}

function check(f, reason, options = {}) {
	const { c, socket, player, logs, saves } = f;
	assert.equal(logs.length, 1);
	const { message, important } = logs[0];
	assert.match(message, options.observer ? /^Disconnected Observer:/ : /^Disconnected Player:/);
	assert.doesNotMatch(message, new RegExp(privateValue));
	const info = JSON.parse(message.split(" Connection: ")[1]);
	assert.equal(info.reason, reason);
	assert.equal(info.transport, options.polling ? "polling" : "websocket");
	assert.equal(info.format, options.msgpack ? "msgpack" : "json");
	assert.equal(
		info.client,
		options.observer ? "unknown" : options.mainframe ? "mainframe" : options.platform || "steam",
	);
	assert.equal(info.server_live, !options.shutdown);
	assert.ok(Number.isFinite(info.duration_ms) && info.duration_ms >= 0);
	assert.equal(c.sockets[socket.id], undefined);
	assert.equal(c.players[socket.id], undefined);
	assert.equal(c.observers[socket.id], undefined);
	assert.equal(Object.keys(c.instances.main.players).length, 0);
	assert.equal(Object.keys(c.instances.main.observers).length, 0);
	if (options.observer) {
		assert.equal(important, undefined, "observer disconnects must not create new production log traffic");
		assert.deepEqual(saves, []);
	} else {
		assert.equal(important, 1);
		assert.equal(player.dc, true);
		assert.equal(c.dc_players[player.real_id], player);
		assert.deepEqual(saves, [{ id: player.real_id, x: 100, y: 200, moving: false }]);
	}
}

for (const options of [{}, { msgpack: true, mainframe: true }, { polling: true, platform: "web" }]) {
	test(`client disconnect keeps its reason and saves once (${JSON.stringify(options)})`, async (t) => {
		const f = await fixture(t, options);
		const disconnected = waitFor(f.socket, "disconnect");
		f.client.disconnect();
		await disconnected;
		check(f, "client namespace disconnect", options);
	});
}

test("server kicks are distinct from client closes", async (t) => {
	const f = await fixture(t);
	f.socket.disconnect();
	check(f, "server namespace disconnect");
});

test("a broken WebSocket records a transport close", async (t) => {
	const f = await fixture(t);
	const disconnected = waitFor(f.socket, "disconnect");
	f.client.io.engine.transport.ws.terminate();
	await disconnected;
	check(f, "transport close");
});

test("an unresponsive client records a real heartbeat timeout", async (t) => {
	const f = await fixture(t, { timeout: true });
	await waitFor(f.socket, "disconnect");
	check(f, "ping timeout");
});

test("transport errors never serialize private or circular error details", async (t) => {
	const f = await fixture(t);
	const error = new Error(privateValue);
	error.context = { authorization: privateValue, error };
	f.socket.conn.onError(error);
	check(f, "transport error");
});

test("server shutdown keeps its reason and saves the character", async (t) => {
	const f = await fixture(t);
	f.c.server.live = false;
	await new Promise((resolve) => f.server.close(resolve));
	check(f, "server shutting down", { shutdown: true });
});

test("observers are removed without promoting their logs to production", async (t) => {
	const options = { observer: true, polling: true };
	const f = await fixture(t, options);
	const disconnected = waitFor(f.socket, "disconnect");
	f.client.disconnect();
	await disconnected;
	check(f, "client namespace disconnect", options);
});

test("the loose-connection limit removes only the excess connection, preserving waiting logins", async (t) => {
	const f = await fixture(t, { observer: true, looseLimit: true });
	const waiting = [];
	for (let i = 0; i < 4; i++) waiting.push(await f.connectObserver());
	assert.equal(Object.keys(f.c.sockets).length, 5);
	const newest = await f.connectObserver();
	assert.equal(f.socket.connected, false, "the oldest observer is removed");
	assert.equal(newest.socket.connected, true);
	for (const { socket } of waiting) assert.equal(socket.connected, true, "other waiting connections survive");
	assert.equal(Object.keys(f.c.sockets).length, 5, "the existing limit still applies");
	assert.equal(Object.keys(f.c.observers).length, 5);
});
