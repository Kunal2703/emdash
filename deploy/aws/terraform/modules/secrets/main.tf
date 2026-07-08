# Secrets Manager entry synced into the cluster by External Secrets Operator.
resource "aws_secretsmanager_secret" "emdash" {
  name                    = "${var.name}-app"
  recovery_window_in_days = 0 # sandbox: purge on destroy so the name is reusable
  tags                    = var.tags
}

resource "aws_secretsmanager_secret_version" "emdash" {
  secret_id = aws_secretsmanager_secret.emdash.id
  secret_string = jsonencode({
    DATABASE_URL          = var.database_url
    EMDASH_ENCRYPTION_KEY = var.encryption_key
  })
}
