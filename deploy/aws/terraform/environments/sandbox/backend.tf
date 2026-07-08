# Per-environment remote state. Create the bucket + lock table once, then
# uncomment. For a first POC you can omit this block to use local state.
#
# terraform {
#   backend "s3" {
#     bucket         = "urumi-tfstate-eu-north-1"
#     key            = "emdash/sandbox/terraform.tfstate"
#     region         = "eu-north-1"
#     dynamodb_table = "terraform-locks"
#     encrypt        = true
#   }
# }
