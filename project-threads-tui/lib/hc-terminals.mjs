// `hc events --json` の行から、project の thread の terminal の表を保つ。hc には書き込まない。
// 1 行目は全 terminal の写し（{ terminals: [...] }）、その後は差分（{ method: "event", params: { type, terminal, data } }）、
// 15 秒ごとの heartbeat、取りこぼしたら missed と新しい写しが来る。
// 表の値は project-threads/state.js が読む形（herdr-app の terminals() と同じ address・state・status・cwd）にそろえる。
// hc の status は { app, state, msg } の object で、state.js は文字列（state）を比べるので、ここで state だけにする

// cwd が <project>/threads/<id>（またはその下）の terminal の thread の id。thread の terminal でなければ null
export function threadIdOfCwd(project, cwd) {
  const prefix = `${project}/threads/`;
  if (typeof cwd !== "string" || !cwd.startsWith(prefix)) return null;
  const id = cwd.slice(prefix.length).split("/")[0];
  return /^t\d+$/.test(id) ? id : null;
}

// hc の terminal 1 件を、一覧が使う値だけにする
export function listTerminal(t) {
  return {
    address: t.address,
    state: t.state,
    status: typeof t.status === "string" ? t.status : (t.status?.state ?? null),
    cwd: t.cwd,
  };
}

// 表（Map<address, terminal>）に hc の 1 行を当てた新しい表を返す。project の thread の terminal だけを持つ。
// 返り値の changed は、表が変わったか（描き直し・ファイルの読み直しの判定に使う）
export function applyHcMessage(table, msg, project) {
  const snapshot = Array.isArray(msg?.terminals) ? msg.terminals
    : Array.isArray(msg?.params?.terminals) ? msg.params.terminals : null;
  if (snapshot !== null) {
    const next = new Map();
    for (const t of snapshot) {
      if (threadIdOfCwd(project, t.cwd) !== null) next.set(t.address, listTerminal(t));
    }
    return { table: next, changed: true };
  }
  if (msg?.method !== "event" || !msg.params) return { table, changed: false };
  const { type, terminal: address, data = {} } = msg.params;
  if (type === "created") {
    if (threadIdOfCwd(project, data.cwd) === null) return { table, changed: false };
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

// 表に新しく出た thread の id。threads/ のファイルを読み直すきっかけにする（bin/start は terminal を起動してから thread.json を
// 書くので、無ければ後で読み直す）。報告と入力は terminal の変化ではなく、threads/ の監視で拾う
export function newThreadIds(prev, next, project) {
  const idsOf = (table) => new Set([...table.values()].map((t) => threadIdOfCwd(project, t.cwd)).filter((id) => id !== null));
  const known = idsOf(prev);
  return [...idsOf(next)].filter((id) => !known.has(id));
}
