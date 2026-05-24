import { Customer } from '../types';
import { normalizeCustomerNameKey } from './normalize';

export const customerMatchesName = (customer: Customer, inputName: string) => {
  const key = normalizeCustomerNameKey(inputName);
  if (!key) return false;
  return normalizeCustomerNameKey(customer.name) === key ||
    (customer.aliases || []).some(alias => normalizeCustomerNameKey(alias) === key);
};

export const findCustomerByName = (customers: Customer[], inputName: string) => (
  customers.find(customer => customerMatchesName(customer, inputName))
);

export const getCustomerNameSuggestions = (customers: Customer[]) => Array.from(new Set(
  customers.flatMap(customer => [customer.name, ...(customer.aliases || [])]).filter(Boolean)
));
