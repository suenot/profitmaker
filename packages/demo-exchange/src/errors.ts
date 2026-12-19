/** Names of the ccxt error classes the demo venue throws. The server maps errors by name. */
export type DemoErrorName =
  | 'BadSymbol'
  | 'BadRequest'
  | 'ArgumentsRequired'
  | 'InsufficientFunds'
  | 'InvalidOrder'
  | 'OrderNotFound'
  | 'NotSupported'
  | 'OperationRejected';

/** An error named like the ccxt class it stands for, so callers handle it the same way. */
export class DemoExchangeError extends Error {
  constructor(name: DemoErrorName, message: string) {
    super(message);
    this.name = name;
  }
}
