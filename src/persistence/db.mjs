function postgresParameters(statement) {
  let index = 0;
  let result = '';
  let single = false;
  let double = false;
  let lineComment = false;
  let blockComment = false;

  for (let i = 0; i < statement.length; i += 1) {
    const char = statement[i];
    const next = statement[i + 1];

    if (lineComment) {
      result += char;
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      result += char;
      if (char === '*' && next === '/') {
        result += next;
        i += 1;
        blockComment = false;
      }
      continue;
    }
    if (!single && !double && char === '-' && next === '-') {
      result += '--';
      i += 1;
      lineComment = true;
      continue;
    }
    if (!single && !double && char === '/' && next === '*') {
      result += '/*';
      i += 1;
      blockComment = true;
      continue;
    }
    if (!double && char === "'") {
      result += char;
      if (single && next === "'") {
        result += next;
        i += 1;
      } else {
        single = !single;
      }
      continue;
    }
    if (!single && char === '"') {
      result += char;
      if (double && next === '"') {
        result += next;
        i += 1;
      } else {
        double = !double;
      }
      continue;
    }
    if (!single && !double && char === '?') {
      index += 1;
      result += `$${index}`;
      continue;
    }
    result += char;
  }
  return result;
}

export function toPostgresQuery(statement) {
  return postgresParameters(statement);
}

function queryClient(sql) {
  return {
    async query(statement, params = []) {
      return sql.unsafe(postgresParameters(statement), params);
    }
  };
}

export function createDatabase(config) {
  let sqlPromise;

  async function pool() {
    if (!sqlPromise) {
      sqlPromise = import('postgres').then(({ default: postgres }) => postgres(config.db.url, {
        max: config.db.poolMax,
        connect_timeout: 10,
        idle_timeout: 20,
        max_lifetime: 60 * 60,
        prepare: true
      }));
    }
    return sqlPromise;
  }

  return {
    // Dedicated connection: lock survives nested import transactions and does not
    // consume a slot in the ordinary application pool. No waiting/takeover.
    async withGarminExclusive(athleteId, fn) {
      const {default: postgres}=await import('postgres');
      const lockSql=postgres(config.db.url,{max:1,connect_timeout:10,idle_timeout:0,max_lifetime:0,prepare:true});
      const scoped=tx=>({...queryClient(tx),transaction:callback=>tx.savepoint(sp=>callback(scoped(sp)))});
      try {
        return await lockSql.begin(async tx=>{
          const conn=scoped(tx);
          const rows=await conn.query("SELECT pg_try_advisory_xact_lock(hashtext('sam:garmin:operation:v2'),hashtext(?)) AS acquired",[athleteId]);
          if(rows[0]?.acquired!==true)return {acquired:false};
          return {acquired:true,value:await fn(conn)};
        });
      } finally {await lockSql.end({timeout:5});}
    },
    async withConcept2Exclusive(athleteId,fn) {
      const {default: postgres}=await import('postgres');
      const lockSql=postgres(config.db.url,{max:1,connect_timeout:10,idle_timeout:0,max_lifetime:0,prepare:true});
      const scoped=tx=>({...queryClient(tx),transaction:callback=>tx.savepoint(sp=>callback(scoped(sp)))});
      try{
        return await lockSql.begin(async tx=>{
          const conn=scoped(tx);
          const rows=await conn.query("SELECT pg_try_advisory_xact_lock(hashtext('sam:concept2:sync:v1'),hashtext(?)) AS acquired",[athleteId]);
          if(rows[0]?.acquired!==true)return {acquired:false};
          return {acquired:true,value:await fn(conn)};
        });
      }finally{await lockSql.end({timeout:5});}
    },
    async query(statement, params = []) {
      const sql = await pool();
      return queryClient(sql).query(statement, params);
    },
    async transaction(fn) {
      const sql = await pool();
      return sql.begin(async tx => fn(queryClient(tx)));
    },
    async close() {
      if (!sqlPromise) return;
      const sql = await sqlPromise;
      await sql.end({ timeout: 5 });
    }
  };
}
