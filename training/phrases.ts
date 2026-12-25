export interface Phrase {
  /**
   * wake: only "Hey Cora".
   * request: "Hey Cora" and a request in one breath, the way people really use it.
   * other: things that sound similar, so she learns not to react to them.
   */
  kind: 'wake' | 'request' | 'other';
  say: string;
  how?: string;
}

const wake = (times: number, how?: string): Phrase[] => Array.from({ length: times }, () => ({ kind: 'wake', say: 'Hey Cora', how }));
const request = (say: string): Phrase => ({ kind: 'request', say: `Hey Cora, ${say}`, how: 'in one breath' });
const other = (say: string): Phrase => ({ kind: 'other', say });

export const PHRASES: readonly Phrase[] = [
  ...wake(5),
  ...wake(3, 'quickly'),
  ...wake(3, 'quietly'),
  ...wake(3, 'from about two metres away'),
  request('bir task aç'),
  request('bugün ne yapacağız'),
  request('bunu not al'),
  request('bu görevi bana ata'),
  request('open a task for this'),
  request('what did we decide'),
  other('Hey Koray'),
  other("Koray'a soralım"),
  other('Kola alalım mı'),
  other('Hey, kolay gelsin'),
  other('Hey, sonra konuşuruz'),
  other('Bu kararı verdik'),
  other('Dekora bakalım'),
  other('Okey, olur'),
  other('Korumaya alalım'),
  other('Hey, hoş geldin'),
];
