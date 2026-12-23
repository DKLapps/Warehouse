import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const copy = read('standard/workflow.yml');
const own = read('.github/workflows/standard.yml');
/** What follows the comment at the top of a file. */
const body = (text: string) => text.slice(text.indexOf('\nname: '));

describe('the shared standard workflow', () => {
  it('is the file the projects’ copy calls, from the main branch', () => {
    const path = /^ {4}uses: DKLapps\/Warehouse\/(\S+)@main$/m.exec(copy)?.[1];
    expect(path).toBe('.github/workflows/project-standard.yml');
    expect(read(path!)).toMatch(/^on:\n {2}workflow_call:$/m);
  });

  it('gets the write permission its sync job asks for: a called workflow cannot take more', () => {
    expect(copy).toMatch(/^ {4}permissions:\n {6}contents: write$/m);
  });

  it('is called by Warehouse itself the same way, from the branch under test', () => {
    expect(body(own)).toBe(body(copy).replace('DKLapps/Warehouse/.github/workflows/project-standard.yml@main', './.github/workflows/project-standard.yml'));
  });
});
