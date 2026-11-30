import test from 'node:test';
import assert from 'node:assert/strict';
import { getLanguage, setLanguage, uiText } from '../web/language.ts';

test('English localizes interface labels and older service messages without changing their values', () => {
  const previous = getLanguage();
  try {
    setLanguage('en');
    assert.equal(uiText('根目录'), 'Root directory');
    assert.equal(uiText('主机模型未就绪'), 'Host model not ready');
    assert.equal(uiText('远程主机的 Codex 未就绪'), 'Remote Codex not ready');
    assert.equal(uiText('此候选已保存为 素材.png'), 'This candidate was saved as 素材.png');
    assert.equal(uiText('未知素材.png'), '未知素材.png');
    setLanguage('zh-CN');
    assert.equal(uiText('根目录'), '根目录');
    assert.equal(uiText('网格 {0}', 2), '网格 2');
  } finally { setLanguage(previous); }
});
