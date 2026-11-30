import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentRun } from '../shared/contracts.ts';
import { allowNotifications, notificationPermission, notifyRun, onAgentNotificationOpen, saveNotificationSound, showNotification } from '../web/notifications.ts';

test('web notifications can be disabled and resumed without changing browser permission', async context => {
  const values = new Map<string, string>();
  const sent: FixtureNotification[] = [];
  let requests = 0;
  class FixtureNotification {
    static permission: NotificationPermission = 'default';
    static async requestPermission() { requests++; return this.permission = 'granted'; }
    onshow?: () => void;
    onclick?: () => void;
    closed = false;
    readonly options: NotificationOptions;
    constructor(_title: string, options: NotificationOptions) {
      this.options = options;
      sent.push(this);
      queueMicrotask(() => this.onshow?.());
    }
    close() { this.closed = true; }
  }
  const location = { origin: 'https://workspace.example.test' };
  const globals = {
    window: { isSecureContext: true, Notification: FixtureNotification, location, top: { location }, focus() {}, setTimeout },
    localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } },
    document: { hidden: false, hasFocus: () => true },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    context.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }

  const project = { id: 'example-project', name: 'Example project' };
  const run = { id: 'example-run', conversationId: 'example-conversation', runner: 'pi', prompt: 'Example task', status: 'succeeded' } as AgentRun;
  const target = { projectId: project.id, conversationId: run.conversationId, runId: run.id };
  let opened: unknown;
  context.after(onAgentNotificationOpen(value => { opened = value; }));
  assert.equal(await notificationPermission(), 'default');
  assert.equal(await allowNotifications(true), 'granted');
  saveNotificationSound(false);
  await notifyRun(run, project, true);
  assert.equal(sent.length, 0);
  await notifyRun(run, project, false);
  assert.equal(sent[0].options.silent, true);
  sent[0].onclick?.();
  assert.equal(sent[0].closed, true);
  assert.deepEqual(opened, target);
  assert.equal(await allowNotifications(false), 'default');
  assert.equal(FixtureNotification.permission, 'granted');
  await notifyRun(run, project, false);
  assert.equal(sent.length, 1);
  await assert.rejects(showNotification('Test', 'Test'), /请先允许/);
  assert.equal(await allowNotifications(true), 'granted');
  assert.equal(requests, 1);
  await notifyRun(run, project, false);
  assert.equal(sent.length, 2);
  globals.window.top = { location: { origin: 'https://embedder.example.test' } };
  assert.equal(await notificationPermission(), 'embedded');
  assert.equal(await allowNotifications(true), 'embedded');
  assert.equal(requests, 1);
});
