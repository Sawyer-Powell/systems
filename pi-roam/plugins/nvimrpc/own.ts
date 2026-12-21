import {
	arr,
	bool,
	int,
	method,
	obj,
	opt,
	Server,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { nvimrpcPlugin } from "./plugin.ts";

/** A 1-based line, 0-based byte column position in a buffer. */
export const Position = obj({ line: int({ min: 1 }), col: int({ min: 0 }) });

export const InstanceArg = opt(str({ min: 1, max: 200 }));

/** Common target arguments: an attached instance, an open file path, or a buffer number. */
export const TargetArgs = {
	instance: InstanceArg,
	file: opt(str({ min: 1, max: 4096 })),
	buf: opt(int({ min: 1 })),
};

export const ReadArgs = {
	...TargetArgs,
	start: opt(int({ min: 1 })),
	end: opt(int({ min: 1 })),
};

export const WriteArgs = { ...TargetArgs, content: str({ max: 4 * 1024 * 1024 }) };

export const EditArgs = {
	...TargetArgs,
	edits: arr(obj({ oldText: str({ min: 1 }), newText: str() }), { min: 1, max: 100 }),
};

export const SaveArgs = { ...TargetArgs };

export const InfoArgs = { instance: InstanceArg };

export const LockArgs = {
	...TargetArgs,
	start: Position,
	end: Position,
	label: str({ min: 1, max: 200 }),
	ttl: opt(int({ min: 1, max: 86_400 })),
};

export const UnlockArgs = {
	instance: InstanceArg,
	lockId: opt(int({ min: 1 })),
	all: opt(bool()),
};

export const LocksArgs = { instance: InstanceArg };

export const AttachArgs = { instance: InstanceArg };

export const DetachArgs = { instance: InstanceArg };

export const ReadAnswer = obj({
	instance: str(),
	buf: int(),
	file: str(),
	lines: arr(str()),
	total: int(),
});

export const WriteAnswer = obj({
	instance: str(),
	buf: int(),
	file: str(),
	written: int(),
});

export const EditAnswer = obj({
	instance: str(),
	buf: int(),
	file: str(),
	replaced: int(),
});

export const SaveAnswer = obj({
	instance: str(),
	buf: int(),
	file: str(),
	saved: bool(),
});

export const BufferInfo = obj({
	buf: int(),
	file: str(),
	modified: bool(),
	cursor: obj({ line: int(), col: int() }),
	mode: str(),
});

export const InfoAnswer = obj({
	instances: arr(obj({ instance: str(), buffers: arr(BufferInfo) })),
});

export const LockAnswer = obj({ instance: str(), lockId: int() });

export const UnlockAnswer = obj({ removed: int() });

export const LockInfo = obj({
	id: int(),
	owner: str(),
	label: str(),
	start: Position,
	end: Position,
	constraint: bool(),
});

export const LocksAnswer = obj({ locks: arr(LockInfo) });

export const AttachAnswer = obj({ instance: str(), session: SessionId });

export const DetachAnswer = obj({ instance: str(), detached: bool() });

export type ReadResult = Static<typeof ReadAnswer>;
export type WriteResult = Static<typeof WriteAnswer>;
export type EditResult = Static<typeof EditAnswer>;
export type SaveResult = Static<typeof SaveAnswer>;
export type InfoResult = Static<typeof InfoAnswer>;
export type LockResult = Static<typeof LockAnswer>;
export type UnlockResult = Static<typeof UnlockAnswer>;
export type LocksResult = Static<typeof LocksAnswer>;
export type AttachResult = Static<typeof AttachAnswer>;
export type DetachResult = Static<typeof DetachAnswer>;

/** The server object the agent tools call for session `session`. */
export const NvimTools = nvimrpcPlugin.remote("bridge", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		read: method(obj(ReadArgs), ReadAnswer),
		write: method(obj(WriteArgs), WriteAnswer),
		edit: method(obj(EditArgs), EditAnswer),
		save: method(obj(SaveArgs), SaveAnswer),
		info: method(obj(InfoArgs), InfoAnswer),
		lock: method(obj(LockArgs), LockAnswer),
		unlock: method(obj(UnlockArgs), UnlockAnswer),
		locks: method(obj(LocksArgs), LocksAnswer),
		attach: method(obj(AttachArgs), AttachAnswer),
		detach: method(obj(DetachArgs), DetachAnswer),
	},
});
