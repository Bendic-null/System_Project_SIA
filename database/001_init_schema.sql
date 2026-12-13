SELECT 'users (all 9 roles)' AS table_check, COUNT(*) AS row_count FROM users
UNION ALL SELECT 'sites', COUNT(*) FROM sites
UNION ALL SELECT 'cost_centers', COUNT(*) FROM cost_centers
UNION ALL SELECT 'catalog_items', COUNT(*) FROM catalog_items
UNION ALL SELECT 'suppliers', COUNT(*) FROM suppliers
UNION ALL SELECT 'inventory_balances', COUNT(*) FROM inventory_balances
UNION ALL SELECT 'stock_batches (FEFO/FIFO)', COUNT(*) FROM stock_batches
UNION ALL SELECT 'stock_issues (90-day history)', COUNT(*) FROM stock_issues
UNION ALL SELECT 'purchase_requests', COUNT(*) FROM purchase_requests
UNION ALL SELECT 'purchase_orders', COUNT(*) FROM purchase_orders
UNION ALL SELECT 'goods_receipts (pending)', COUNT(*) FROM goods_receipts;
