import { defineCatalogs } from '@hk/client/i18n';

/**
 * The words of the settings pages (row 4.3d), under "settings.", and
 * core's refusals there under "settings.chart.problem.<code>": the same
 * code reads differently here than in onboarding. Arabic comes later.
 */
export const SETTINGS_MESSAGES = defineCatalogs({
  en: {
    'settings.nav.back': 'Back to the app',
    'settings.group.business': 'Business',
    'settings.group.accounting': 'Accounting',
    'settings.group.sales': 'Sales',
    'settings.group.account': 'Account',
    'settings.group.you': 'You',
    'settings.page.accounts': 'Chart of accounts',
    'settings.chart.title': 'Chart of accounts',
    'settings.chart.description':
      'Your accounts, plus any you add. System accounts can’t be removed.',
    'settings.chart.descriptionOf':
      'Accounts from the {framework} chart, plus any you add. System accounts can’t be removed.',
    'settings.chart.add': 'Add an account',
    'settings.chart.failed': 'We couldn’t load your chart of accounts.',
    'settings.chart.retry': 'Try again',
    'settings.chart.search': 'Search by code or name',
    'settings.chart.view': 'Show',
    'settings.chart.view.all': 'All',
    'settings.chart.view.balance': 'Balance sheet',
    'settings.chart.view.income': 'Income and expenses',
    'settings.chart.showArchived': 'Show archived',
    'settings.chart.loading': 'Loading your accounts…',
    'settings.chart.empty': 'No accounts yet.',
    'settings.chart.noMatch': 'No account matches “{search}”.',
    'settings.chart.taxNote':
      'Tax codes live on catalogue items, not accounts. An invoice line takes the code from its item, and you can change it on the line.',
    'settings.chart.system': 'System',
    'settings.chart.archived': 'Archived',
    'settings.chart.column.code': 'Code',
    'settings.chart.column.account': 'Account',
    'settings.chart.column.usedIn': 'Used in',
    'settings.chart.column.actions': 'Actions',
    'settings.chart.edit': 'Edit',
    'settings.chart.editAccount': 'Edit {account}',
    'settings.chart.usedIn.all': 'All branches',
    'settings.chart.usedIn.extendable': 'All branches, which may add their own',
    'settings.chart.usedIn.hidden': 'Not in branches',
    'settings.chart.usedIn.own': 'Only {branch}',
    'settings.chart.usedIn.unknown': 'A closed branch',
    'settings.chart.saved.added': '{account} added',
    'settings.chart.saved.changed': '{account} saved',
    'settings.chart.saved.archived': '{account} archived',
    'settings.chart.saved.restored': '{account} restored',
    'settings.chart.cancel': 'Cancel',
    'settings.chart.add.title': 'Add an account',
    'settings.chart.add.parent': 'Goes under',
    'settings.chart.add.parentHint':
      'The account it belongs to. It takes that account’s type.',
    'settings.chart.add.noParent': 'No account matches.',
    'settings.chart.add.takesOver': '{parent} is in use',
    'settings.chart.add.takesOverText':
      'The new account takes over its balance and what HK records there. {parent} becomes a heading, and nothing is recorded on it any more.',
    'settings.chart.add.codeHint': 'Usually starts with {code}.',
    'settings.chart.add.save': 'Add account',
    'settings.chart.add.saveTakingOver': 'Add and take over',
    'settings.chart.field.code': 'Code',
    'settings.chart.field.nameEn': 'Name in English',
    'settings.chart.field.nameFr': 'Name in French',
    'settings.chart.field.currency': 'Currency (optional)',
    'settings.chart.field.currencyHint':
      'Three letters, as USD, to keep a foreign-currency bank account in its currency. Leave empty for any.',
    'settings.chart.field.currencyInvalid': 'Use a three-letter code, as USD.',
    'settings.chart.field.policy': 'Branches',
    'settings.chart.field.branches': 'Branches that use it',
    'settings.chart.field.branchesNeeded': 'Choose at least one branch.',
    'settings.chart.policy.INHERIT': 'As the account above',
    'settings.chart.policy.INHERIT.text':
      'Follows the account it belongs to. At the top, every branch uses it.',
    'settings.chart.policy.BRANCH_EXTENDABLE': 'Branches may add their own',
    'settings.chart.policy.BRANCH_EXTENDABLE.text':
      'Every branch uses it, and each may add accounts of its own beneath it.',
    'settings.chart.policy.BRANCH_RESTRICTED': 'Only the branches chosen',
    'settings.chart.policy.BRANCH_RESTRICTED.text':
      'Only the branches you choose see it and record on it.',
    'settings.chart.policy.HIDDEN_IN_BRANCHES': 'Hidden in branches',
    'settings.chart.policy.HIDDEN_IN_BRANCHES.text':
      'Only the whole business sees it, as for the owners’ own accounts.',
    'settings.chart.edit.title': 'Edit {account}',
    'settings.chart.edit.archived':
      'This account is archived. Restore it to change it.',
    'settings.chart.edit.codeLocked':
      'A system account keeps its code: HK records there.',
    'settings.chart.edit.restore': 'Restore',
    'settings.chart.edit.archive': 'Archive',
    'settings.chart.edit.save': 'Save',
    'settings.chart.problem.other': 'That couldn’t be done. Try again.',
    'settings.chart.problem.ACCOUNTS_CODE_TAKEN':
      'Another account has this code. Choose another.',
    'settings.chart.problem.ACCOUNTS_CODE_INVALID':
      'That code can’t be used. Use letters, digits and dots only.',
    'settings.chart.problem.ACCOUNTS_CODE_PATTERN':
      'That code doesn’t follow your country’s chart. It usually starts with the code of the account above.',
    'settings.chart.problem.ACCOUNTS_CHANGED_MEANWHILE':
      'Someone changed this account meanwhile. Close this, check it, and try again.',
    'settings.chart.problem.ACCOUNTS_LOCKED':
      'A system account keeps its code and can’t be archived.',
    'settings.chart.problem.ACCOUNTS_HOLDS_ROLE':
      'HK records on this account. Give that to another account before archiving it.',
    'settings.chart.problem.ACCOUNTS_HAS_CHILDREN':
      'Archive the accounts beneath it first.',
    'settings.chart.problem.ACCOUNTS_BALANCE_NOT_ZERO':
      'This account still holds money. Move its balance first, then archive it.',
    'settings.chart.problem.ACCOUNTS_CURRENCY_FIXED':
      'Amounts are already recorded here, so its currency stays.',
    'settings.chart.problem.ACCOUNTS_CURRENCY_INVALID':
      'Use a three-letter currency code, as USD.',
    'settings.chart.problem.ACCOUNTS_PARENT_ARCHIVED':
      'The account above is archived. Restore it first.',
    'settings.chart.problem.ACCOUNTS_TOO_DEEP':
      'The chart can’t go deeper here. Choose an account higher up.',
    'settings.chart.problem.ACCOUNTS_BRANCH_POLICY_INVALID':
      'Choose at least one branch, or another setting.',
    'settings.chart.problem.ACCOUNTS_BRANCH_POLICY_IN_USE':
      'Branches have their own accounts beneath this one, so this setting stays.',
    'settings.chart.problem.ACCOUNTS_ARCHIVED':
      'This account is archived. Restore it first.',
    'settings.chart.problem.ACCOUNTS_ACCESS_DENIED':
      'You don’t have permission to change the chart.',
    'settings.chart.problem.ACCOUNTS_BRANCH_NOT_ALLOWED':
      'Your branch can’t change this account.',
  },
  fr: {
    'settings.nav.back': 'Retour à l’application',
    'settings.group.business': 'Entreprise',
    'settings.group.accounting': 'Comptabilité',
    'settings.group.sales': 'Ventes',
    'settings.group.account': 'Abonnement',
    'settings.group.you': 'Vous',
    'settings.page.accounts': 'Plan comptable',
    'settings.chart.title': 'Plan comptable',
    'settings.chart.description':
      'Vos comptes, et ceux que vous ajoutez. Les comptes système ne peuvent pas être supprimés.',
    'settings.chart.descriptionOf':
      'Les comptes du plan {framework}, et ceux que vous ajoutez. Les comptes système ne peuvent pas être supprimés.',
    'settings.chart.add': 'Ajouter un compte',
    'settings.chart.failed': 'Impossible de charger votre plan comptable.',
    'settings.chart.retry': 'Réessayer',
    'settings.chart.search': 'Rechercher par numéro ou nom',
    'settings.chart.view': 'Afficher',
    'settings.chart.view.all': 'Tous',
    'settings.chart.view.balance': 'Bilan',
    'settings.chart.view.income': 'Produits et charges',
    'settings.chart.showArchived': 'Afficher les archivés',
    'settings.chart.loading': 'Chargement de vos comptes…',
    'settings.chart.empty': 'Aucun compte pour l’instant.',
    'settings.chart.noMatch': 'Aucun compte ne correspond à « {search} ».',
    'settings.chart.taxNote':
      'Les codes de taxe sont portés par les articles du catalogue, pas par les comptes. Une ligne de facture reprend le code de son article, et vous pouvez le changer sur la ligne.',
    'settings.chart.system': 'Système',
    'settings.chart.archived': 'Archivé',
    'settings.chart.column.code': 'Numéro',
    'settings.chart.column.account': 'Compte',
    'settings.chart.column.usedIn': 'Utilisé dans',
    'settings.chart.column.actions': 'Actions',
    'settings.chart.edit': 'Modifier',
    'settings.chart.editAccount': 'Modifier {account}',
    'settings.chart.usedIn.all': 'Toutes les succursales',
    'settings.chart.usedIn.extendable':
      'Toutes les succursales, qui peuvent ajouter les leurs',
    'settings.chart.usedIn.hidden': 'Pas dans les succursales',
    'settings.chart.usedIn.own': 'Seulement {branch}',
    'settings.chart.usedIn.unknown': 'Une succursale fermée',
    'settings.chart.saved.added': '{account} ajouté',
    'settings.chart.saved.changed': '{account} enregistré',
    'settings.chart.saved.archived': '{account} archivé',
    'settings.chart.saved.restored': '{account} restauré',
    'settings.chart.cancel': 'Annuler',
    'settings.chart.add.title': 'Ajouter un compte',
    'settings.chart.add.parent': 'Se place sous',
    'settings.chart.add.parentHint':
      'Le compte dont il fait partie. Il en prend le type.',
    'settings.chart.add.noParent': 'Aucun compte ne correspond.',
    'settings.chart.add.takesOver': '{parent} est utilisé',
    'settings.chart.add.takesOverText':
      'Le nouveau compte reprend son solde et ce que HK y enregistre. {parent} devient un compte de regroupement, sur lequel plus rien n’est enregistré.',
    'settings.chart.add.codeHint': 'Commence en général par {code}.',
    'settings.chart.add.save': 'Ajouter le compte',
    'settings.chart.add.saveTakingOver': 'Ajouter et reprendre',
    'settings.chart.field.code': 'Numéro',
    'settings.chart.field.nameEn': 'Nom en anglais',
    'settings.chart.field.nameFr': 'Nom en français',
    'settings.chart.field.currency': 'Devise (facultatif)',
    'settings.chart.field.currencyHint':
      'Trois lettres, comme USD, pour garder un compte bancaire en devise dans sa devise. Laissez vide pour toutes.',
    'settings.chart.field.currencyInvalid':
      'Utilisez un code de trois lettres, comme USD.',
    'settings.chart.field.policy': 'Succursales',
    'settings.chart.field.branches': 'Succursales qui l’utilisent',
    'settings.chart.field.branchesNeeded':
      'Choisissez au moins une succursale.',
    'settings.chart.policy.INHERIT': 'Comme le compte au-dessus',
    'settings.chart.policy.INHERIT.text':
      'Suit le compte dont il fait partie. Tout en haut, toutes les succursales l’utilisent.',
    'settings.chart.policy.BRANCH_EXTENDABLE':
      'Les succursales peuvent ajouter les leurs',
    'settings.chart.policy.BRANCH_EXTENDABLE.text':
      'Toutes les succursales l’utilisent, et chacune peut ajouter ses propres comptes en dessous.',
    'settings.chart.policy.BRANCH_RESTRICTED':
      'Seulement les succursales choisies',
    'settings.chart.policy.BRANCH_RESTRICTED.text':
      'Seules les succursales choisies le voient et y enregistrent.',
    'settings.chart.policy.HIDDEN_IN_BRANCHES': 'Masqué dans les succursales',
    'settings.chart.policy.HIDDEN_IN_BRANCHES.text':
      'Seule l’entreprise dans son ensemble le voit, comme pour les comptes des associés.',
    'settings.chart.edit.title': 'Modifier {account}',
    'settings.chart.edit.archived':
      'Ce compte est archivé. Restaurez-le pour le modifier.',
    'settings.chart.edit.codeLocked':
      'Un compte système garde son numéro : HK y enregistre.',
    'settings.chart.edit.restore': 'Restaurer',
    'settings.chart.edit.archive': 'Archiver',
    'settings.chart.edit.save': 'Enregistrer',
    'settings.chart.problem.other': 'Cela n’a pas pu être fait. Réessayez.',
    'settings.chart.problem.ACCOUNTS_CODE_TAKEN':
      'Un autre compte a ce numéro. Choisissez-en un autre.',
    'settings.chart.problem.ACCOUNTS_CODE_INVALID':
      'Ce numéro ne peut pas être utilisé. Utilisez seulement des lettres, des chiffres et des points.',
    'settings.chart.problem.ACCOUNTS_CODE_PATTERN':
      'Ce numéro ne suit pas le plan de votre pays. Il commence en général par le numéro du compte au-dessus.',
    'settings.chart.problem.ACCOUNTS_CHANGED_MEANWHILE':
      'Quelqu’un a modifié ce compte entre-temps. Fermez, vérifiez, puis réessayez.',
    'settings.chart.problem.ACCOUNTS_LOCKED':
      'Un compte système garde son numéro et ne peut pas être archivé.',
    'settings.chart.problem.ACCOUNTS_HOLDS_ROLE':
      'HK enregistre sur ce compte. Confiez cela à un autre compte avant de l’archiver.',
    'settings.chart.problem.ACCOUNTS_HAS_CHILDREN':
      'Archivez d’abord les comptes en dessous.',
    'settings.chart.problem.ACCOUNTS_BALANCE_NOT_ZERO':
      'Ce compte a encore un solde. Déplacez-le d’abord, puis archivez le compte.',
    'settings.chart.problem.ACCOUNTS_CURRENCY_FIXED':
      'Des montants y sont déjà enregistrés : sa devise ne change plus.',
    'settings.chart.problem.ACCOUNTS_CURRENCY_INVALID':
      'Utilisez un code de devise de trois lettres, comme USD.',
    'settings.chart.problem.ACCOUNTS_PARENT_ARCHIVED':
      'Le compte au-dessus est archivé. Restaurez-le d’abord.',
    'settings.chart.problem.ACCOUNTS_TOO_DEEP':
      'Le plan ne peut pas aller plus profond ici. Choisissez un compte plus haut.',
    'settings.chart.problem.ACCOUNTS_BRANCH_POLICY_INVALID':
      'Choisissez au moins une succursale, ou un autre réglage.',
    'settings.chart.problem.ACCOUNTS_BRANCH_POLICY_IN_USE':
      'Des succursales ont leurs propres comptes sous celui-ci : ce réglage reste.',
    'settings.chart.problem.ACCOUNTS_ARCHIVED':
      'Ce compte est archivé. Restaurez-le d’abord.',
    'settings.chart.problem.ACCOUNTS_ACCESS_DENIED':
      'Vous n’avez pas l’autorisation de modifier le plan comptable.',
    'settings.chart.problem.ACCOUNTS_BRANCH_NOT_ALLOWED':
      'Votre succursale ne peut pas modifier ce compte.',
  },
  ar: {},
});
