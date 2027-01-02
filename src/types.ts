export type Currency = 'USD' | 'MXN';
export type AccountType = 'bank' | 'credit';
export type DateOrder = 'mdy' | 'dmy';

export interface Account {
  /** Folder name under statements/, for example "MX - BBVA debit". */
  name: string;
  country: 'US' | 'MX';
  currency: Currency;
  type: AccountType;
  dateOrder: DateOrder;
  /** Set in settings.json when a file shows purchases as positive numbers and the automatic check gets it wrong. */
  flipSign?: boolean;
}

/** One row as read from a statement. Money in is positive, money out is negative. */
export interface RawRow {
  date: string; // YYYY-MM-DD
  description: string;
  amount: number;
  /** Set when the statement itself says what the row is. */
  tag?: 'payment' | 'installment' | 'advance' | 'fee';
}

/** What a card statement asks for. */
export interface Obligation {
  /** Missing when the bank prints the date as a picture. */
  due?: string;
  /** Pay this much to avoid interest. */
  full: number;
  minimum: number;
  /** Everything owed, including installments that are not due yet. */
  owed: number;
  annualRate?: number;
}

/** A purchase or balance that a card bills in monthly parts, as its last statement shows it. */
export interface Installment {
  name: string;
  /** The amount that was split. */
  amount: number;
  /** What is not billed yet, without fees or interest. */
  owed: number;
  billed: number;
  of: number;
  /** What each month costs, with fees, interest and tax. */
  monthly: number;
  /** The part of `monthly` that is a fixed fee with its tax. */
  fee: number;
  /** The day the next part is billed. */
  next: string;
}

/** A loan statement, such as an Infonavit mortgage. Its payments are already in the bank account that paid them. */
export interface Loan {
  name: string;
  currency: Currency;
  through: string;
  /** Everything owed, with interest up to the statement date. */
  owed: number;
  principal: number;
  annualRate?: number;
  /** What the lender asks for each month when no employer pays it. */
  monthlyPayment?: number;
  payments: { date: string; amount: number; fees: number; interest: number; principal: number }[];
}

/** What an investment account has on the day of its statement. Its trades are not income or spending. */
export interface Holdings {
  name: string;
  currency: Currency;
  retirement: boolean;
  through: string;
  total: number;
  /** Without a symbol, a fund keeps its amount, like cash. */
  funds: { name: string; symbol?: string; shares: number; price: number; amount: number }[];
  /** What the total has above the funds that could be read. */
  rest: number;
  /** The funds add up to the total of the statement. */
  checked: boolean;
}

export interface ParsedFile {
  rows: RawRow[];
  /** True when the format defines the sign, so credit card sign detection must not run. */
  signIsReliable: boolean;
  openingBalance?: number;
  closingBalance?: number;
  /** Period the statement covers. */
  from?: string;
  through?: string;
  obligation?: Obligation;
  /** The yearly interest of a card, also when nothing is owed. */
  annualRate?: number;
  /** Installments of a card that still have parts to bill. */
  plans?: Installment[];
  loan?: Loan;
  holdings?: Holdings;
  /** What the file itself says about its account. */
  identity?: Identity;
  /** Things the person should know about, such as lines that looked like transactions but could not be read. */
  warnings: string[];
}

/** Whose statement a file is, when it can be told. */
export interface Identity { bank?: string; type?: 'checking' | 'savings' | 'credit'; country?: 'US' | 'MX'; currency?: Currency; last4?: string }

export type Kind = 'earning' | 'expense' | 'transfer';

export interface Transaction extends RawRow {
  account: string;
  currency: Currency;
  file: string;
  kind: Kind;
  category: string;
  usd: number | null;
  mxn: number | null;
  /** Why the person may want to check this one. */
  review?: string;
}
