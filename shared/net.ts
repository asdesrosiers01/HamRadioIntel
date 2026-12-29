export type NetState = { state: 'unknown' | 'online' | 'offline'; /** When an outside server last answered since the program started. */ lastOkAt: number | null };
