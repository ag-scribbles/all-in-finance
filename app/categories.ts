// The categories of the workbook. The ones for living costs count toward the weekly limit. The others have their own line in the plan.
import type { Currency } from '../src/types.ts';
import type { Countries, Every } from './setup.ts';

export const LIVING_CATEGORIES = ['Groceries', 'Eating out', 'Food delivery', 'Entertainment', 'Convenience stores', 'Gas and car', 'Transport and travel', 'Shopping', 'Subscriptions', 'Health', 'Kids and school', 'Gifts', 'Cash', 'Sent to someone', 'Paid or transferred', 'Other'];
export const BILL_CATEGORIES = ['Rent', 'Bills and utilities', 'Insurance'];
export const LOAN_CATEGORIES = ['Mortgage', 'Car payment', 'Loan payment'];
export const INCOME_CATEGORIES = ['Salary', 'Bonus', 'Stock plan sale', 'Interest and cashback', 'Taxes refunded', 'Received from someone', 'Other income'];
export const PLAN_CATEGORIES = [...BILL_CATEGORIES, ...LOAN_CATEGORIES, 'Taxes', 'Bank fees and interest', ...INCOME_CATEGORIES, 'Between my accounts', 'Card payment', 'Card payment or own transfer', 'Cash advance', 'Installment on an earlier purchase'];

/** What the app has to know about the plan, kept in Lists!N3. `monthly` names the bills and income that come every month. Statement
 * lines before `entriesFrom` are left out, because the Entries sheet has a limit. */
export type AboutBook = { every: Every; countries: Countries; main: Currency; monthly: string[]; keep: number; entriesFrom: string };
