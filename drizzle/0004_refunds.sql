CREATE TABLE refunds (
  refundId TEXT PRIMARY KEY,
  paymentId TEXT NOT NULL REFERENCES payments(paymentId),
  refundDate TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0),
  notes TEXT NOT NULL,
  closePlan INTEGER NOT NULL CHECK(closePlan IN (0,1)),
  createdAt TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE INDEX refunds_payment ON refunds(paymentId,amount);
--> statement-breakpoint
CREATE INDEX refunds_date ON refunds(refundDate DESC);
