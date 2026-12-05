CREATE TABLE IF NOT EXISTS items (
    id SERIAL PRIMARY KEY,
    inventory_name VARCHAR(255) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    photo_filename TEXT,

    CONSTRAINT valid_name
        CHECK (LENGTH(TRIM(inventory_name)) > 0)
);
