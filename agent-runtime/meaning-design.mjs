import {readFileSync} from 'node:fs';
export const MEANING_PROMPT=readFileSync(new URL('./prompts/meaning-design.txt',import.meta.url),'utf8').trim();
export const MEANING_START='开始人生意义探索';
