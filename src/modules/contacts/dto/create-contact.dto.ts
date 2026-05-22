export class CreateContactDto {
  firstName?: string;
  lastName?: string;
  email: string;
  phone?: string;
  company?: string;
  contactType?: string; // 'vendor', 'client', 'candidate'
  visibility?: string; // 'private', 'team', 'public'
  tags?: string[];
  notes?: string;
}

export class UpdateContactDto extends CreateContactDto {}
