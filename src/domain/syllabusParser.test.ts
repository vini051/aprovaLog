import { describe, expect, it } from 'vitest';
import { normalizeCanonicalName, parseSyllabusText } from './syllabusParser';
import type { Subject, Topic } from '../types/domain';

const existingSubjects: Subject[] = [
  {
    id: 'subj-adm',
    name: 'Direito Administrativo',
    short_name: 'DADM',
    color_hex: '#10b981',
    is_archived: false,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
];

const existingTopics: Topic[] = [
  {
    id: 'topic-lic',
    subject_id: 'subj-adm',
    parent_topic_id: null,
    name: 'Licitações e Contratos',
    sort_order: 0,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'topic-pregao',
    subject_id: 'subj-adm',
    parent_topic_id: 'topic-lic',
    name: 'Pregão',
    sort_order: 0,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
];

describe('parseSyllabusText', () => {
  it('parses indented lists with 2 spaces/TAB and extracts numeric syllabus codes', () => {
    const text = [
      'Direito Administrativo:',
      '  1 Licitações e Contratos',
      '    1.1 Princípios',
      '      1.1.1 Legalidade e Impessoalidade',
      '    1.2 Pregao',
      '  2 Atos Administrativos',
      '\t\t2.1 Atributos do Ato',
    ].join('\n');

    const res = parseSyllabusText(text, {
      mode: 'indented',
      existingSubjects,
      existingTopics,
    });

    expect(res.subjects).toHaveLength(1);
    const adm = res.subjects[0];
    expect(adm.isNew).toBe(false);
    expect(adm.existingSubjectId).toBe('subj-adm');

    // Topic 1 matched existing "Licitações e Contratos"
    expect(adm.topics).toHaveLength(2);
    const t1 = adm.topics[0];
    expect(t1.name).toBe('Licitações e Contratos');
    expect(t1.syllabusCode).toBe('1');
    expect(t1.isNew).toBe(false);
    expect(t1.existingTopicId).toBe('topic-lic');

    // Children of Topic 1: "Princípios" (new) + "Pregao" (deduplicated accent-insensitively with "Pregão")
    expect(t1.children).toHaveLength(2);
    expect(t1.children[0].name).toBe('Princípios');
    expect(t1.children[0].syllabusCode).toBe('1.1');
    expect(t1.children[0].isNew).toBe(true);
    expect(t1.children[0].children[0].name).toBe('Legalidade e Impessoalidade');
    expect(t1.children[0].children[0].syllabusCode).toBe('1.1.1');

    expect(t1.children[1].name).toBe('Pregão');
    expect(t1.children[1].syllabusCode).toBe('1.2');
    expect(t1.children[1].isNew).toBe(false);
    expect(t1.children[1].existingTopicId).toBe('topic-pregao');

    // Topic 2 with TAB nested child
    const t2 = adm.topics[1];
    expect(t2.name).toBe('Atos Administrativos');
    expect(t2.syllabusCode).toBe('2');
    expect(t2.children[0].name).toBe('Atributos do Ato');
    expect(t2.children[0].syllabusCode).toBe('2.1');
  });

  it('parses delimited paths (>) and TSV spreadsheet pastes with header skipping and deduplication', () => {
    const delimitedText = [
      'Disciplina > Assunto > Subassunto',
      'direito administrativo > 1 licitacoes e contratos > 1.1 Pregão',
      'Direito Administrativo > 1 Licitações e Contratos > 1.2 Dispensa',
      'Direito Tributário > 1 Sistema Tributário Nacional > 1.1 Competência Tributária',
    ].join('\n');

    const res = parseSyllabusText(delimitedText, {
      mode: 'delimited',
      existingSubjects,
      existingTopics,
    });

    expect(res.subjects).toHaveLength(2);
    expect(res.stats.existingSubjects).toBe(1);
    expect(res.stats.newSubjects).toBe(1);

    const adm = res.subjects[0];
    expect(adm.existingSubjectId).toBe('subj-adm');
    expect(adm.topics).toHaveLength(1);
    expect(adm.topics[0].existingTopicId).toBe('topic-lic');
    expect(adm.topics[0].children).toHaveLength(2);
    expect(adm.topics[0].children[0].existingTopicId).toBe('topic-pregao');
    expect(adm.topics[0].children[1].name).toBe('Dispensa');
    expect(adm.topics[0].children[1].isNew).toBe(true);

    // TSV spreadsheet paste
    const tsv = [
      'Disciplina\tAssunto\tSubassunto',
      'Língua Portuguesa\t1. Morfossintaxe\t1.1 Crase',
      'Lingua Portuguesa\t1. Morfossintaxe\t1.2 Regência Verbal',
    ].join('\n');

    const tsvRes = parseSyllabusText(tsv, {
      mode: 'delimited',
      existingSubjects: [],
      existingTopics: [],
    });

    expect(tsvRes.subjects).toHaveLength(1);
    expect(tsvRes.subjects[0].topics).toHaveLength(1);
    expect(tsvRes.subjects[0].topics[0].children).toHaveLength(2);
    expect(tsvRes.subjects[0].topics[0].children[0].syllabusCode).toBe('1.1');
  });

  it('normalizes accents and whitespace consistently', () => {
    expect(normalizeCanonicalName('  Licitações   Públicas  ')).toBe('licitacoes publicas');
  });
});
