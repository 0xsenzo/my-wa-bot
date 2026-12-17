module.exports = {
  apps: [
    {
      name: 'bot-cust01',
      script: 'index.js',
      env: { CUST_ID: 'cust_01' }
    },
    {
      name: 'bot-cust02',
      script: 'index.js',
      env: { CUST_ID: 'cust_02' }
    }
  ]
};