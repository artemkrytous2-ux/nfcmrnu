-- NFCMENU safe-migrations / 74: products.weight (граммовка / объём блюда)
--
-- Добавляет необязательную текстовую метку порции (например «250 г», «300 мл»).
-- Пустая строка = не показывать гостю.
-- Не запускать автоматически: применить вручную в Supabase SQL Editor после ревью.
--
-- Зависит от: public.products.

ALTER TABLE public.products
ADD COLUMN weight text NOT NULL DEFAULT '';

ALTER TABLE public.products
ADD CONSTRAINT products_weight_length
CHECK (char_length(weight) <= 32);
