export type NavTab =
  | 'dashboard'
  | 'cycle'
  | 'study'
  | 'reviews'
  | 'history'
  | 'taxonomy'
  | 'settings';

export interface NavItemConfig {
  id: NavTab;
  label: string;
  shortLabel: string;
  hash: string;
}

export const NAV_ITEMS: readonly NavItemConfig[] = [
  { id: 'dashboard', label: 'Dashboard', shortLabel: 'Início', hash: '#/dashboard' },
  { id: 'cycle', label: 'Ciclo', shortLabel: 'Ciclo', hash: '#/ciclo' },
  { id: 'study', label: 'Estudar', shortLabel: 'Estudar', hash: '#/estudar' },
  { id: 'reviews', label: 'Revisões', shortLabel: 'Revisões', hash: '#/revisoes' },
  { id: 'history', label: 'Histórico', shortLabel: 'Hist.', hash: '#/historico' },
  { id: 'taxonomy', label: 'Editais & Matérias', shortLabel: 'Editais', hash: '#/editais' },
  { id: 'settings', label: 'Configurações', shortLabel: 'Ajustes', hash: '#/configuracoes' },
];
