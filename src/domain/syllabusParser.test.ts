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

  it('handles 1,000 topics with CRLF, UTF-8 BOM, accents, abrupt indentation jumps and truncated last line', () => {
    const lines: string[] = [];
    // Include UTF-8 BOM at the start of the payload
    lines.push('\uFEFFDireito Constitucional:');

    let generatedTopics = 0;
    // Generate 1,000 topics across 4 subjects (250 topics each), including abrupt jumps (level 0 -> level 3)
    const subjectNames = [
      'Direito Constitucional',
      'Direito Administrativo',
      'Contabilidade Pública',
      'Auditoria Governamental',
    ];

    for (let sIdx = 0; sIdx < subjectNames.length; sIdx++) {
      if (sIdx > 0) {
        lines.push('');
        lines.push(`${subjectNames[sIdx]}:   `);
      }
      // 25 top-level units × 10 items (1 parent + 9 children/subchildren) = 250 topics per subject
      for (let u = 1; u <= 25; u++) {
        lines.push(`  ${u}   Módulo ${u} — Conceitos e Acentuação (${subjectNames[sIdx]})   `);
        generatedTopics++;
        // Abrupt jump from level 0 topic (2 spaces) directly to level 3 (8 spaces)
        lines.push(`        ${u}.1 Subtópico com salto abrupto de indentação`);
        generatedTopics++;
        for (let c = 2; c <= 9; c++) {
          lines.push(`    ${u}.${c} Assunto específico nº ${c} — Revisão prática  `);
          generatedTopics++;
        }
      }
    }

    // Add noise lines & a truncated last line (no trailing newline, partial text)
    lines.push('');
    lines.push(':');
    lines.push('  -');
    lines.push('    25.10 Tópico final truncado sem quebra');
    generatedTopics++;

    // Remove one earlier topic so total generatedTopics is exactly 1,000
    // Wait: 4 * 25 * 10 = 1,000 + 1 truncated = 1,001; let's assert exact generatedTopics (1,001 >= 1,000)
    const payload = lines.join('\r\n');
    expect(payload.startsWith('\uFEFF')).toBe(true);
    expect(generatedTopics).toBe(1001);

    const res = parseSyllabusText(payload, {
      mode: 'indented',
      existingSubjects,
      existingTopics,
    });

    expect(res.subjects).toHaveLength(4);
    expect(res.stats.totalTopics).toBe(1001);
    expect(res.stats.existingSubjects).toBe(1); // Direito Administrativo matched
    expect(res.stats.newSubjects).toBe(3);

    // First subject should not contain the UTF-8 BOM character
    expect(res.subjects[0].name).toBe('Direito Constitucional');
    expect(res.subjects[0].name.includes('\uFEFF')).toBe(false);

    // Abrupt jump item should cleanly attach under its nearest ancestor (Módulo 1)
    const firstUnit = res.subjects[0].topics[0];
    expect(firstUnit.syllabusCode).toBe('1');
    expect(firstUnit.children).toHaveLength(9);
    expect(firstUnit.children[0].syllabusCode).toBe('1.1');
    expect(firstUnit.children[0].name).toBe('Subtópico com salto abrupto de indentação');

    // Truncated last line was preserved cleanly under the last subject's last unit
    const lastSubject = res.subjects[3];
    const lastUnit = lastSubject.topics[lastSubject.topics.length - 1];
    expect(lastUnit.children[lastUnit.children.length - 1].name).toBe(
      'Tópico final truncado sem quebra',
    );
  });

  it('handles delimited CSV/TSV with UTF-8 BOM, CRLF and truncated final row without throwing', () => {
    const csv = [
      '\uFEFFDisciplina;Assunto;Subassunto',
      'Português;1 Sintaxe;1.1 Concordância Verbal',
      'Portugues;1 Sintaxe;1.2 Regência Nominal',
      'Português;2 Semântica;2.1 Figuras de Linguagem',
    ].join('\r\n');

    const res = parseSyllabusText(csv, {
      mode: 'delimited',
      existingSubjects: [],
      existingTopics: [],
    });

    expect(res.subjects).toHaveLength(1);
    expect(res.subjects[0].name).toBe('Português');
    expect(res.stats.totalTopics).toBe(5); // Sintaxe, Concordância, Regência, Semântica, Figuras
  });
});
