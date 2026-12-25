const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

async function init() {
  console.log('Starting LetCloud database initialization...');
  
  const connectionConfig = {
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true
  };

  try {
    // 1. Connect without database to create it
    const connection = await mysql.createConnection(connectionConfig);
    console.log('Connected to MySQL server successfully.');

    // 2. Read schema.sql
    const schemaPath = path.join(__dirname, 'schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');

    console.log('Running database schema creation...');
    await connection.query(`DROP DATABASE IF EXISTS ${process.env.DB_NAME || 'letcloud_db'}`);
    await connection.query(schemaSql);
    console.log('Database and tables created/verified successfully.');

    // 3. Check if database is already seeded
    await connection.query(`USE ${process.env.DB_NAME || 'letcloud_db'}`);
    const [rows] = await connection.query('SELECT COUNT(*) as count FROM tbl_admin');
    
    if (rows[0].count === 0) {
      console.log('No users found. Seeding initial data...');
      const seedPath = path.join(__dirname, 'seed.sql');
      const seedSql = fs.readFileSync(seedPath, 'utf8');
      
      await connection.query(seedSql);
      console.log('Database seeded successfully.');
    } else {
      console.log('Database already has data. Skipping seed to prevent duplicate errors.');
    }

    await connection.end();
    console.log('Database initialization completed successfully!');
    process.exit(0);
  } catch (error) {
    console.error('Error during database initialization:', error);
    process.exit(1);
  }
}

init();
