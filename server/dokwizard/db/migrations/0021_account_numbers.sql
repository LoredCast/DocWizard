-- Account numbers are never given out twice. SQLite would reuse the highest one after its account was
-- deleted, and whatever else goes by the number (a service around DokWizard (ARCHITECTURE.md §13.8),
-- data kept in browsers) would take the new account for the old one.
CREATE TABLE last_user_id (id INTEGER NOT NULL);
INSERT INTO last_user_id(id) SELECT COALESCE(MAX(id), 0) FROM users;
CREATE TRIGGER users_last_id AFTER INSERT ON users WHEN NEW.id > (SELECT id FROM last_user_id)
BEGIN
    UPDATE last_user_id SET id = NEW.id;
END;
