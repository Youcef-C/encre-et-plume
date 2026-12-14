import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UpdateProjectInfoDto } from './update-project-info.dto';
import { PublishChapterDto, UpdateChapterDto } from './chapter.dto';

// Studio 5C / 5E length caps live on the wire DTOs (the global ValidationPipe is the boundary).
async function invalid(cls: new () => object, body: Record<string, unknown>): Promise<string[]> {
  return (await validate(plainToInstance(cls, body) as object, { whitelist: true })).map((e) => e.property);
}

describe('Studio sheet DTOs', () => {
  it('caps the work résumé at 600 characters (5C)', async () => {
    expect(await invalid(UpdateProjectInfoDto, { synopsis: 'a'.repeat(600) })).toEqual([]);
    expect(await invalid(UpdateProjectInfoDto, { synopsis: 'a'.repeat(601) })).toEqual(['synopsis']);
  });

  it('caps the chapter résumé at 400 and the end note at 600 characters (5E)', async () => {
    expect(await invalid(UpdateChapterDto, { resume: 'a'.repeat(400), endNote: null })).toEqual([]);
    expect(await invalid(UpdateChapterDto, { resume: 'a'.repeat(401) })).toEqual(['resume']);
    expect(await invalid(UpdateChapterDto, { endNote: 'a'.repeat(601) })).toEqual(['endNote']);
  });

  it('5F publish: every option is a required boolean, the date optional', async () => {
    const ok = { premium: false, allowComments: true, allowOffline: false, readingVersion: false, notifyFollowers: true };
    expect(await invalid(PublishChapterDto, ok)).toEqual([]);
    expect(await invalid(PublishChapterDto, { ...ok, publishAt: '2099-01-01T18:00:00.000Z' })).toEqual([]);
    expect(await invalid(PublishChapterDto, { ...ok, premium: 'oui' })).toEqual(['premium']);
    expect(await invalid(PublishChapterDto, { premium: false })).toEqual(['allowComments', 'allowOffline', 'readingVersion', 'notifyFollowers']);
    expect(await invalid(UpdateChapterDto, { allowOffline: 1 })).toEqual(['allowOffline']);
  });
});
