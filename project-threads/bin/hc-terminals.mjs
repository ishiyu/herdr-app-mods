// `hc events --json` の行から、hc の terminal の表を保つ。hc に固有の読み替えで、_host.sh の host_events（hc-events.mjs）だけが使う。
// 1 行目は全 terminal の写し（{ terminals: [...] }）、その後は差分（{ method: "event", params: { type, terminal, data } }）、
// 15 秒ごとの heartbeat、取りこぼしたら missed と新しい写しが来る。
// 表の値は host_terminals と同じ形（address・state・status・cwd）にそろえる。
// hc の status は { app, state, msg } の object で、state.js は文字列（state）を比べるので、ここで state だけにする

// hc の terminal 1 件を、一覧が使う値だけにする
export function listTerminal(t) {
  return {
    address: t.address,
    state: t.state,
    status: typeof t.status === "string" ? t.status : (t.status?.state ?? null),
    cwd: t.cwd ?? null,
  };
}

// 表（Map<address, terminal>）に hc の 1 行を当てた新しい表を返す。
// 返り値の changed は、表が変わりうる行だったか（heartbeat や一覧に出さない種類の差分なら false）
export function applyHcMessage(table, msg) {
  const snapshot = Array.isArray(msg?.terminals) ? msg.terminals
    : Array.isArray(msg?.params?.terminals) ? msg.params.terminals : null;
  if (snapshot !== null) {
    return { table: new Map(snapshot.map((t) => [t.address, listTerminal(t)])), changed: true };
  }
  if (msg?.method !== "event" || !msg.params) return { table, changed: false };
  const { type, terminal: address, data = {} } = msg.params;
  if (type === "created") {
    const next = new Map(table);
    next.set(address, listTerminal({ ...data, address }));
    return { table: next, changed: true };
  }
  const current = table.get(address);
  if (!current) return { table, changed: false };
  let updated = null;
  if (type === "removed") {
    const next = new Map(table);
    next.delete(address);
    return { table: next, changed: true };
  } else if (type === "finished") {
    updated = { ...current, state: "finished", status: null };
  } else if (type === "lost") {
    updated = { ...current, state: "lost" };
  } else if (type === "restarted") {
    updated = { ...current, state: "live" };
  } else if (type === "status") {
    updated = { ...current, status: listTerminal({ status: data.status ?? null }).status };
  } else {
    // turn・title・size・keep・foreground・doc・labels は一覧に出さない
    return { table, changed: false };
  }
  const next = new Map(table);
  next.set(address, updated);
  return { table: next, changed: true };
}
