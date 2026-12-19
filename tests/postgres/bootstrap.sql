create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create role authenticated; create role anon; create role service_role bypassrls;
grant usage on schema auth to authenticated,service_role;
create schema storage;
create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);
