# Winner Checkout

This context defines the payment obligation created when an auction closes with a winning bid and the outcome of the winner's payment.

## Purchases and payment

**Purchase**:
The winning bidder's obligation to pay the final winning bid for a closed auction.
_Avoid_: Order, invoice

**Purchase status**:
The purchase's payment outcome: `pending` until payment is confirmed, then `paid`.
_Avoid_: Checkout status

**Checkout session**:
A hosted payment page associated with one purchase.
_Avoid_: Purchase, payment

**Payment attempt**:
One try to pay a pending purchase. A retry remains part of the same purchase.
_Avoid_: New purchase, new order

**Payment confirmation**:
The verified payment-provider result that marks a purchase as paid.
_Avoid_: Success redirect

**Winning bidder**:
The bidder associated with the highest accepted bid when an auction closes. If amounts tie, the most recently accepted bid wins.

