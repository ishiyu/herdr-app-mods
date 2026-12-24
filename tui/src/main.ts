#!/usr/bin/env node
// project の thread の一覧を、terminal の中で動く画面として出す。herdr-app の mod の local projects の一覧の代わり。
//
// usage: node main.ts <project のフォルダ>
//
// 一覧と thread の状態は中核の pj（repo の core/src/bin/pj）から受け、hc・Herdr・Tern と thread のファイルには直接触らない
// （lib/app.ts）。ここは Ink で描き、キーを Screen に渡すだけ

import React, { useEffect, useState } from "react";
import { render, Box, Text, useInput, usePaste, useCursor, useWindowSize, useApp } from "ink";
import * as fs from "node:fs/promises";
import path from "node:path";
import { App } from "./lib/app.ts";

function usage(message?: string): never {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write("usage: node main.ts <project のフォルダ>\n");
  process.exit(1);
}

const h = React.createElement;

function View({ app }: { app: App }) {
  const [, setTick] = useState(0);
  useEffect(() => app.subscribe(() => setTick((n) => n + 1)), [app]);
  const { columns, rows } = useWindowSize();
  const { exit, suspendTerminal } = useApp();
  const { setCursorPosition } = useCursor();
  useInput((input, key) => {
    app.handle(app.screen.key(input, key), { exit, suspendTerminal });
    app.emit();
  });
  usePaste((text) => {
    app.screen.paste(text);
    app.emit();
  });
  const { lines, cursor } = app.screen.render(columns, rows);
  setCursorPosition(cursor);
  return h(Box, { flexDirection: "column", width: columns, height: rows },
    lines.map((line, i) => h(Text, { key: i, wrap: "truncate-end" }, line === "" ? " " : line)));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1) usage();
  const project = path.resolve(args[0]);
  try {
    await fs.stat(`${project}/project.json`);
  } catch {
    usage(`${project}/project.json がありません（project のフォルダを渡してください）`);
  }
  const app = new App(project);
  const ink = render(h(View, { app }), { alternateScreen: true, kittyKeyboard: { mode: "auto" } });
  app.start();
  await ink.waitUntilExit();
  app.close();
  process.exit(0);
}

main();
