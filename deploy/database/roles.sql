-- Run by the database entrypoint on the first start of a new volume.
\getenv auth_password AUTH_DB_PASSWORD
\getenv storage_password STORAGE_DB_PASSWORD
\getenv rest_password REST_DB_PASSWORD
alter role supabase_auth_admin with password :'auth_password';
alter role supabase_storage_admin with password :'storage_password';
alter role authenticator with password :'rest_password';
